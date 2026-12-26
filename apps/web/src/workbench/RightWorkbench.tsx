import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Button, Icon, IconButton, Menu, StatusDot, type IconName } from "@silan/ui";
import { RightAuxiliaryViews } from "./RightAuxiliaryViews.tsx";
import { RightNoteView, type RightNoteHeaderState } from "./RightNoteView.tsx";
import type { SilanDaemonClient } from "../transport/daemon-client.ts";
import type { NoteEditOperationInput } from "../transport/types.ts";
import type { W3bShredded410Handler } from "../transport/w3b-client.ts";
import type {
  ConnectionMode,
  ContextWindowSnapshot,
  LiveViewLayer,
  RightWorkbenchTabItem,
  RightWorkbenchTabKind,
  WorkbenchArtifactItem,
  WorkbenchBrowserModel,
  WorkbenchFileItem,
  WorkbenchLiveActivityState,
  WorkbenchNoteItem,
  WorkbenchSpaceItem,
} from "./types.ts";

export interface RightWorkbenchProps {
  open: boolean;
  isOfflineDemo: boolean;
  connectionMode?: ConnectionMode;
  daemonClient?: SilanDaemonClient;
  onShredded410?: W3bShredded410Handler;
  activeSpace?: WorkbenchSpaceItem | null;
  contextSnapshot: ContextWindowSnapshot;
  craftInspectorOpen: boolean;
  onToggleCraftInspector: (open?: boolean) => void;
  mountedFolderLabel: string;
  tabs: readonly RightWorkbenchTabItem[];
  activeTabId: string | null;
  notes: Readonly<Record<string, WorkbenchNoteItem>>;
  artifact: WorkbenchArtifactItem;
  files: readonly WorkbenchFileItem[];
  selectedFileId: string | null;
  browser: WorkbenchBrowserModel;
  liveActivity: WorkbenchLiveActivityState;
  liveViewLayer: LiveViewLayer;
  liveTerminalExpanded: boolean;
  activeGrantTermLabel: string | null;
  onSelectTab: (tabId: string) => void;
  onAddTab: (kind: RightWorkbenchTabKind) => void;
  onOpenNoteById: (noteId: string) => void;
  onCloseTab: (tabId: string) => void;
  onCloseWorkbench: () => void;
  onNoteSubTabChange: (noteId: string, tab: "body" | "history" | "info") => void;
  onSaveNoteOperations: (
    noteId: string,
    operations: readonly NoteEditOperationInput[],
    baseRevision?: number,
  ) => void;
  onAcknowledgeNoteReread: (noteId: string) => void;
  onUpdateSurfaceQty: (noteId: string, blockId: string, delta: number) => void;
  onTriggerSampleConflict: (noteId: string) => void;
  onResolveConflict: (
    noteId: string,
    blockId: string,
    choice: "kept_human" | "accepted_agent" | "merged_manually",
    mergedText?: string,
  ) => void;
  onArtifactFilterChange: (filter: string) => void;
  onWriteArtifactToNote: () => void;
  onRevokeGrant: (grantId: string) => void;
  onOpenPersonalSoftwareEvolution?: () => void;
  onNotify?: (message: string) => void;
  onSelectFile: (fileId: string) => void;
  onToggleBrowserTakeover: () => void;
  onTakeoverLiveControl: () => void;
  onLiveViewLayerChange: (layer: LiveViewLayer) => void;
  onToggleLiveTerminal: () => void;
  onUndockLiveToBottom: () => void;
  onStopActiveRun: () => void;
}

const TAB_ICON: Readonly<Record<RightWorkbenchTabKind, IconName>> = {
  note: "file-text",
  context: "layers",
  artifact: "table-2",
  files: "folder",
  browser: "external-link",
  live_view: "monitor",
  canvas: "grid",
};

const EMPTY_NOTE_HEADER: RightNoteHeaderState = {
  isDirty: false,
  onSave: () => {},
  onDiscard: () => {},
};

export function RightWorkbench({
  open,
  isOfflineDemo,
  connectionMode,
  daemonClient,
  onShredded410,
  activeSpace,
  contextSnapshot,
  craftInspectorOpen,
  onToggleCraftInspector,
  mountedFolderLabel,
  tabs,
  activeTabId,
  notes,
  artifact,
  files,
  selectedFileId,
  browser,
  liveActivity,
  liveViewLayer,
  liveTerminalExpanded,
  activeGrantTermLabel,
  onSelectTab,
  onAddTab,
  onOpenNoteById,
  onCloseTab,
  onCloseWorkbench,
  onNoteSubTabChange,
  onSaveNoteOperations,
  onAcknowledgeNoteReread,
  onUpdateSurfaceQty,
  onTriggerSampleConflict,
  onResolveConflict,
  onArtifactFilterChange,
  onWriteArtifactToNote,
  onRevokeGrant,
  onOpenPersonalSoftwareEvolution,
  onNotify,
  onSelectFile,
  onToggleBrowserTakeover,
  onTakeoverLiveControl,
  onLiveViewLayerChange,
  onToggleLiveTerminal,
  onUndockLiveToBottom,
  onStopActiveRun,
}: RightWorkbenchProps) {
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null;
  const headerRef = useRef<HTMLElement | null>(null);
  const tabsListRef = useRef<HTMLDivElement | null>(null);
  const [headerWidthPx, setHeaderWidthPx] = useState<number>(0);
  const [noteHeaderState, setNoteHeaderState] = useState<RightNoteHeaderState>(EMPTY_NOTE_HEADER);

  const handleNoteHeaderStateChange = useCallback((next: RightNoteHeaderState) => {
    setNoteHeaderState((prev) =>
      prev.isDirty === next.isDirty && prev.onSave === next.onSave && prev.onDiscard === next.onDiscard
        ? prev
        : next,
    );
  }, []);

  // [M2] Observe header width so inline tab cap shrinks gracefully (no 1440px truncation or 390px 0-char squeeze)
  useEffect(() => {
    const el = headerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setHeaderWidthPx(w);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  const activeNote =
    activeTab?.kind === "note"
      ? (notes[activeTab.entityId ?? ""] ?? Object.values(notes)[0] ?? null)
      : null;

  const isNoteView = activeTab?.kind === "note" && activeNote !== null;

  const maxInlineTabs = useMemo(() => {
    if (headerWidthPx === 0) {
      return typeof window !== "undefined" && window.innerWidth < 640 ? 2 : 4;
    }
    const actionReserve = isNoteView
      ? noteHeaderState.isDirty
        ? 292
        : 178
      : 118;
    const tabBudget = Math.max(108, headerWidthPx - actionReserve);
    return Math.max(1, Math.min(4, Math.floor(tabBudget / 108)));
  }, [headerWidthPx, isNoteView, noteHeaderState.isDirty]);

  const { visibleTabs, overflowTabs } = useMemo(() => {
    if (tabs.length <= maxInlineTabs) {
      return { visibleTabs: tabs, overflowTabs: [] as RightWorkbenchTabItem[] };
    }
    const activeIdx = activeTab ? tabs.findIndex((t) => t.id === activeTab.id) : 0;
    const safeActiveIdx = activeIdx >= 0 ? activeIdx : 0;
    const pickedIndices = new Set<number>([safeActiveIdx]);
    for (let i = 0; i < tabs.length && pickedIndices.size < maxInlineTabs; i += 1) {
      pickedIndices.add(i);
    }
    const visible: RightWorkbenchTabItem[] = [];
    const overflow: RightWorkbenchTabItem[] = [];
    tabs.forEach((tab, idx) => {
      if (pickedIndices.has(idx)) visible.push(tab);
      else overflow.push(tab);
    });
    return { visibleTabs: visible, overflowTabs: overflow };
  }, [tabs, activeTab, maxInlineTabs]);

  useEffect(() => {
    if (!open || !activeTab) return;
    const el = tabsListRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  }, [open, activeTab?.id]);

  const handleTabListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (visibleTabs.length <= 1) return;
    const tabButtons = Array.from(
      tabsListRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [],
    );
    const focusedIdx = tabButtons.findIndex((btn) => btn === document.activeElement);
    if (focusedIdx === -1) return;

    let nextIdx: number | null = null;
    if (event.key === "ArrowRight") nextIdx = (focusedIdx + 1) % tabButtons.length;
    else if (event.key === "ArrowLeft")
      nextIdx = (focusedIdx - 1 + tabButtons.length) % tabButtons.length;
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = tabButtons.length - 1;

    if (nextIdx !== null) {
      event.preventDefault();
      const targetTab = visibleTabs[nextIdx];
      tabButtons[nextIdx]?.focus();
      if (targetTab) onSelectTab(targetTab.id);
    }
  };

  const handleCloseTabWithFocus = (tabId: string) => {
    const isLastTab = tabs.length <= 1;
    onCloseTab(tabId);
    if (isLastTab && typeof window !== "undefined") {
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLElement>("[data-right-toggle]")?.focus();
      });
    }
  };

  return (
    <aside
      aria-label="右侧多内容工作台"
      aria-hidden={!open}
      data-right-workbench=""
      data-open={open ? "true" : "false"}
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface-subtle"
    >
      {/* [M6] Single 48px (h-12) topbar pixel-aligned with CenterTopbar (eliminates 132px 3-tier header stack) */}
      <header
        ref={headerRef}
        className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-background px-2.5"
      >
        <div
          ref={tabsListRef}
          role="tablist"
          aria-label="右侧工作台页签"
          data-right-tablist=""
          onKeyDown={handleTabListKeyDown}
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        >
          {visibleTabs.map((tab) => {
            const selected = activeTab?.id === tab.id;
            return (
              <div
                key={tab.id}
                className={`group/tab inline-flex h-7 min-w-[84px] shrink-0 items-center rounded-md border transition-colors ${
                  selected
                    ? "max-w-[168px] border-border/80 bg-fill-active text-foreground"
                    : "max-w-[136px] border-transparent bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                <button
                  type="button"
                  role="tab"
                  tabIndex={selected ? 0 : -1}
                  aria-selected={selected}
                  data-right-tab={tab.id}
                  data-tab-kind={tab.kind}
                  onClick={() => onSelectTab(tab.id)}
                  className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent px-2 text-left text-xs font-medium text-inherit outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  {tab.kind === "live_view" && tab.liveActive ? (
                    <StatusDot status={liveActivity.status} showLabel={false} />
                  ) : (
                    <Icon name={TAB_ICON[tab.kind]} size="xs" className="shrink-0" />
                  )}
                  <span className="truncate">{tab.title}</span>
                </button>
                {tab.closable !== false ? (
                  <button
                    type="button"
                    aria-label={`关闭 ${tab.title}`}
                    data-close-tab={tab.id}
                    onClick={() => handleCloseTabWithFocus(tab.id)}
                    className={`mr-0.5 size-4.5 shrink-0 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent text-muted-foreground transition-opacity hover:bg-background/80 hover:text-foreground ${
                      selected
                        ? "inline-flex opacity-70 hover:opacity-100"
                        : "hidden opacity-75 hover:opacity-100 group-hover/tab:inline-flex group-focus-within/tab:inline-flex"
                    }`}
                  >
                    <Icon name="x" size="xs" />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isNoteView && noteHeaderState.isDirty ? (
            <>
              <Button size="sm" variant="ghost" onClick={noteHeaderState.onDiscard}>
                放弃
              </Button>
              <Button
                size="sm"
                variant="primary"
                data-save-note-btn=""
                onClick={noteHeaderState.onSave}
              >
                保存更改
              </Button>
            </>
          ) : null}

          {isNoteView && activeNote ? (
            <>
              <IconButton
                size="sm"
                variant={activeNote.activeTab === "history" ? "secondary" : "ghost"}
                aria-label={activeNote.activeTab === "history" ? "返回纸面正文" : "查看版本历史"}
                aria-pressed={activeNote.activeTab === "history"}
                tooltip={activeNote.activeTab === "history" ? "返回纸面正文" : `版本历史 (v${activeNote.revision})`}
                data-note-history-toggle=""
                onClick={() =>
                  onNoteSubTabChange(
                    activeNote.id,
                    activeNote.activeTab === "history" ? "body" : "history",
                  )
                }
              >
                <Icon name="clock" size="xs" />
              </IconButton>

              <IconButton
                size="sm"
                variant={craftInspectorOpen ? "secondary" : "ghost"}
                aria-label={craftInspectorOpen ? "收起纸面检查器" : "展开纸面检查器"}
                aria-pressed={craftInspectorOpen}
                tooltip={craftInspectorOpen ? "收起检查器" : "纸面检查器"}
                data-craft-inspector-toggle=""
                onClick={() => onToggleCraftInspector()}
              >
                <Icon name="sliders" size="xs" />
              </IconButton>
            </>
          ) : null}

          {overflowTabs.length > 0 ? (
            <Menu.Root>
              <Menu.Trigger
                render={
                  <IconButton
                    size="sm"
                    variant="ghost"
                    aria-label={`更多已打开页签（${overflowTabs.length}）`}
                    tooltip={`更多已打开页签（${overflowTabs.length}）`}
                    data-wb-overflow-tabs=""
                  >
                    <Icon name="more-horizontal" size="xs" />
                  </IconButton>
                }
              />
              <Menu.Portal>
                <Menu.Content side="bottom" align="end" sideOffset={6} aria-label="更多已打开页签">
                  {overflowTabs.map((tab) => (
                    <Menu.Item
                      key={tab.id}
                      leading={<Icon name={TAB_ICON[tab.kind]} size="xs" />}
                      onSelect={() => onSelectTab(tab.id)}
                    >
                      {tab.title}
                    </Menu.Item>
                  ))}
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>
          ) : null}

          <Menu.Root>
            <Menu.Trigger
              render={
                <IconButton
                  size="sm"
                  variant="ghost"
                  aria-label="打开新页签"
                  tooltip="打开新页签"
                  data-wb-add-tab=""
                >
                  <Icon name="plus" size="xs" />
                </IconButton>
              }
            />
            <Menu.Portal>
              <Menu.Content side="bottom" align="end" sideOffset={6} aria-label="新增工作台页签">
                <Menu.Item
                  leading={<Icon name="file-text" size="xs" />}
                  onSelect={() => onAddTab("note")}
                >
                  新建动态笔记
                </Menu.Item>
                <Menu.Item
                  leading={<Icon name="layers" size="xs" />}
                  onSelect={() => onAddTab("context")}
                >
                  关联上下文
                </Menu.Item>
                <Menu.Item
                  leading={<Icon name="table-2" size="xs" />}
                  onSelect={() => onAddTab("artifact")}
                >
                  打开对比视图
                </Menu.Item>
                <Menu.Item
                  leading={<Icon name="folder" size="xs" />}
                  onSelect={() => onAddTab("files")}
                >
                  查看挂载文件
                </Menu.Item>
                <Menu.Item
                  leading={<Icon name="external-link" size="xs" />}
                  onSelect={() => onAddTab("browser")}
                >
                  打开外部网页预览
                </Menu.Item>
                <Menu.Item
                  leading={<Icon name="monitor" size="xs" />}
                  onSelect={() => onAddTab("live_view")}
                >
                  查看实况进展
                </Menu.Item>
                <Menu.Item
                  leading={<Icon name="grid" size="xs" />}
                  onSelect={() => onAddTab("canvas")}
                >
                  打开无边画布
                </Menu.Item>
                {onOpenPersonalSoftwareEvolution ? (
                  <>
                    <Menu.Separator />
                    <Menu.Item
                      leading={<Icon name="sliders" size="xs" />}
                      onSelect={onOpenPersonalSoftwareEvolution}
                    >
                      个人软件演进
                    </Menu.Item>
                  </>
                ) : null}
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>

          <IconButton
            size="sm"
            variant="ghost"
            aria-label="收起右侧工作台"
            tooltip="收起右侧工作台"
            onClick={onCloseWorkbench}
          >
            <Icon name="x" size="xs" />
          </IconButton>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-hidden">
        {isNoteView && activeNote ? (
          <RightNoteView
            key={activeNote.id}
            note={activeNote}
            spaceName={activeSpace?.name ?? "当前空间"}
            isOfflineDemo={isOfflineDemo}
            inspectorOpen={craftInspectorOpen}
            onToggleInspector={onToggleCraftInspector}
            onHeaderStateChange={handleNoteHeaderStateChange}
            onTabChange={(t) => onNoteSubTabChange(activeNote.id, t)}
            onSaveOperations={(ops, baseRevision) =>
              onSaveNoteOperations(activeNote.id, ops, baseRevision)
            }
            onAcknowledgeReread={() => onAcknowledgeNoteReread(activeNote.id)}
            onUpdateSurfaceQty={(blockId, delta) => onUpdateSurfaceQty(activeNote.id, blockId, delta)}
            onOpenPersonalSoftwareEvolution={onOpenPersonalSoftwareEvolution}
            onTriggerSampleConflict={() => onTriggerSampleConflict(activeNote.id)}
            onResolveConflict={(blockId, choice, mergedText) =>
              onResolveConflict(activeNote.id, blockId, choice, mergedText)
            }
            onNotify={onNotify}
          />
        ) : activeTab ? (
          <RightAuxiliaryViews
            kind={activeTab.kind}
            connectionMode={connectionMode}
            daemonClient={daemonClient}
            onShredded410={onShredded410}
            activeSpace={activeSpace}
            notes={notes}
            contextSnapshot={contextSnapshot}
            mountedFolderLabel={mountedFolderLabel}
            artifact={artifact}
            files={files}
            selectedFileId={selectedFileId}
            browser={browser}
            liveActivity={liveActivity}
            liveViewLayer={liveViewLayer}
            liveTerminalExpanded={liveTerminalExpanded}
            activeGrantTermLabel={activeGrantTermLabel}
            onArtifactFilterChange={onArtifactFilterChange}
            onWriteArtifactToNote={onWriteArtifactToNote}
            onOpenNoteById={onOpenNoteById}
            onOpenArtifactTab={() => onAddTab("artifact")}
            onRevokeGrant={onRevokeGrant}
            onOpenPersonalSoftwareEvolution={onOpenPersonalSoftwareEvolution}
            onOpenRightTab={onSelectTab}
            onNotify={onNotify}
            onSelectFile={onSelectFile}
            onToggleBrowserTakeover={onToggleBrowserTakeover}
            onTakeoverLiveControl={onTakeoverLiveControl}
            onLiveViewLayerChange={onLiveViewLayerChange}
            onToggleLiveTerminal={onToggleLiveTerminal}
            onUndockLiveToBottom={onUndockLiveToBottom}
            onStopActiveRun={onStopActiveRun}
          />
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-xs text-muted-foreground">
            点击上方「+」打开动态笔记、关联上下文、文件或实况视图。
          </div>
        )}
      </div>
    </aside>
  );
}
