import { useEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { Icon, IconButton, Menu, SplitPane, StatusDot, type IconName } from "@silan/ui";
import { cx } from "@silan/ui/foundation";
import { RightAuxiliaryViews } from "./RightAuxiliaryViews.tsx";
import { RightNoteView } from "./RightNoteView.tsx";
import type { SilanDaemonClient } from "../transport/daemon-client.ts";
import type { W3bShredded410Handler } from "../transport/w3b-client.ts";
import type {
  ConnectionMode,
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
  canDockRight: boolean;
  isOfflineDemo: boolean;
  connectionMode?: ConnectionMode;
  daemonClient?: SilanDaemonClient;
  onShredded410?: W3bShredded410Handler;
  activeSpace?: WorkbenchSpaceItem | null;
  mountedFolderLabel: string;
  widthPx: number;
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
  onResize: (nextWidthPx: number) => void;
  onSelectTab: (tabId: string) => void;
  onAddTab: (kind: RightWorkbenchTabKind) => void;
  onCloseTab: (tabId: string) => void;
  onCloseWorkbench: () => void;
  onNoteSubTabChange: (noteId: string, tab: "body" | "history" | "info") => void;
  onSaveNoteParagraph: (noteId: string, blockId: string, content: string, baseRevision?: number) => void;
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
  artifact: "table-2",
  files: "folder",
  browser: "external-link",
  live_view: "monitor",
  canvas: "grid",
};

const MAX_INLINE_TABS = 4;

/**
 * Craft 3.7.4 cool-mineral multi-content Right Workbench:
 * - #S1 = A: collapsed by default, smooth on-demand expand (400px, resizable 340–640px).
 * - #S2 = A: free plain multi-tabs with MRU close fallback.
 * - [M-3]: Caps inline tabs to 4 + crisp `···` overflow menu so 400px never clips Chinese characters in half.
 * - [M-5]: Non-nested sibling tab & close buttons, roving ArrowLeft/ArrowRight keys, focus restore on last-tab close.
 */
export function RightWorkbench({
  open,
  canDockRight,
  isOfflineDemo,
  connectionMode,
  daemonClient,
  onShredded410,
  activeSpace,
  mountedFolderLabel,
  widthPx,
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
  onResize,
  onSelectTab,
  onAddTab,
  onCloseTab,
  onCloseWorkbench,
  onNoteSubTabChange,
  onSaveNoteParagraph,
  onAcknowledgeNoteReread,
  onUpdateSurfaceQty,
  onTriggerSampleConflict,
  onResolveConflict,
  onArtifactFilterChange,
  onWriteArtifactToNote,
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
  const tabsListRef = useRef<HTMLDivElement | null>(null);

  // [M-3]: Keep at most 4 inline tabs (always including activeTab) and move excess into clean `···` overflow menu
  const { visibleTabs, overflowTabs } = useMemo(() => {
    if (tabs.length <= MAX_INLINE_TABS) {
      return { visibleTabs: tabs, overflowTabs: [] as RightWorkbenchTabItem[] };
    }
    const activeIdx = activeTab ? tabs.findIndex((t) => t.id === activeTab.id) : 0;
    const safeActiveIdx = activeIdx >= 0 ? activeIdx : 0;
    const pickedIndices = new Set<number>([safeActiveIdx]);
    // Prefer neighboring / trailing tabs so active + recent tabs fit cleanly with zero mid-char clipping
    for (let i = tabs.length - 1; i >= 0 && pickedIndices.size < MAX_INLINE_TABS; i -= 1) {
      pickedIndices.add(i);
    }
    const visible: RightWorkbenchTabItem[] = [];
    const overflow: RightWorkbenchTabItem[] = [];
    tabs.forEach((tab, idx) => {
      if (pickedIndices.has(idx)) visible.push(tab);
      else overflow.push(tab);
    });
    return { visibleTabs: visible, overflowTabs: overflow };
  }, [tabs, activeTab]);

  useEffect(() => {
    if (!open || !activeTab) return;
    const el = tabsListRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  }, [open, activeTab?.id]);

  const handleTabListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (visibleTabs.length <= 1) return;
    const tabButtons = Array.from(tabsListRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
    const focusedIdx = tabButtons.findIndex((btn) => btn === document.activeElement);
    if (focusedIdx === -1) return;

    let nextIdx: number | null = null;
    if (event.key === "ArrowRight") nextIdx = (focusedIdx + 1) % tabButtons.length;
    else if (event.key === "ArrowLeft") nextIdx = (focusedIdx - 1 + tabButtons.length) % tabButtons.length;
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

  const activeNote =
    activeTab?.kind === "note"
      ? (notes[activeTab.entityId ?? ""] ?? Object.values(notes)[0] ?? null)
      : null;

  return (
    <>
      {open && canDockRight ? (
        <SplitPane
          label="调整右侧工作台宽度"
          value={widthPx}
          min={340}
          max={640}
          direction="end"
          onResize={onResize}
        />
      ) : null}

      <aside
        className="wb-right-pane"
        aria-label="右侧多内容工作台"
        aria-hidden={!open}
        data-right-workbench=""
        data-open={open ? "true" : "false"}
        style={open && canDockRight ? { width: `${widthPx}px` } : undefined}
      >
        <div className="wb-sheet-handle" aria-hidden="true" />

        <header className="wb-right-topbar">
          <div
            ref={tabsListRef}
            className="wb-right-tabs"
            role="tablist"
            aria-label="右侧工作台页签"
            onKeyDown={handleTabListKeyDown}
          >
            {visibleTabs.map((tab) => {
              const selected = activeTab?.id === tab.id;
              return (
                <div
                  key={tab.id}
                  className={cx("wb-right-tab-item", selected && "is-selected")}
                >
                  <button
                    type="button"
                    role="tab"
                    tabIndex={selected ? 0 : -1}
                    aria-selected={selected}
                    className="wb-right-tab"
                    data-right-tab={tab.id}
                    data-tab-kind={tab.kind}
                    onClick={() => onSelectTab(tab.id)}
                  >
                    {tab.kind === "live_view" && tab.liveActive ? (
                      <StatusDot status={liveActivity.status} showLabel={false} />
                    ) : (
                      <Icon name={TAB_ICON[tab.kind]} size="xs" />
                    )}
                    <span className="wb-right-tab-label">{tab.title}</span>
                  </button>
                  {tab.closable !== false ? (
                    <button
                      type="button"
                      aria-label={`关闭 ${tab.title}`}
                      className="wb-right-tab-close"
                      data-close-tab={tab.id}
                      onClick={() => handleCloseTabWithFocus(tab.id)}
                    >
                      <Icon name="x" size="xs" />
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>

          <div className="wb-right-actions">
            {overflowTabs.length > 0 ? (
              <Menu.Root>
                <Menu.Trigger
                  render={
                    <IconButton
                      size="sm"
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
                  <IconButton size="sm" aria-label="打开新页签" tooltip="打开新页签" data-wb-add-tab="">
                    <Icon name="plus" size="xs" />
                  </IconButton>
                }
              />
              <Menu.Portal>
                <Menu.Content side="bottom" align="end" sideOffset={6} aria-label="新增工作台页签">
                  <Menu.Item leading={<Icon name="file-text" size="xs" />} onSelect={() => onAddTab("note")}>
                    新建动态笔记
                  </Menu.Item>
                  <Menu.Item leading={<Icon name="table-2" size="xs" />} onSelect={() => onAddTab("artifact")}>
                    打开成果矩阵
                  </Menu.Item>
                  <Menu.Item leading={<Icon name="folder" size="xs" />} onSelect={() => onAddTab("files")}>
                    查看挂载文件
                  </Menu.Item>
                  <Menu.Item leading={<Icon name="external-link" size="xs" />} onSelect={() => onAddTab("browser")}>
                    打开外部网页预览
                  </Menu.Item>
                  <Menu.Item leading={<Icon name="monitor" size="xs" />} onSelect={() => onAddTab("live_view")}>
                    查看实况进展
                  </Menu.Item>
                  <Menu.Item leading={<Icon name="grid" size="xs" />} onSelect={() => onAddTab("canvas")}>
                    打开无边画布
                  </Menu.Item>
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>

            <IconButton size="sm" aria-label="收起右侧工作台" tooltip="收起右侧工作台" onClick={onCloseWorkbench}>
              <Icon name="x" size="xs" />
            </IconButton>
          </div>
        </header>

        <div className="wb-right-body">
          {activeTab?.kind === "note" && activeNote ? (
            <RightNoteView
              key={activeNote.id}
              note={activeNote}
              isOfflineDemo={isOfflineDemo}
              onTabChange={(t) => onNoteSubTabChange(activeNote.id, t)}
              onSaveParagraph={(blockId, content, baseRevision) =>
                onSaveNoteParagraph(activeNote.id, blockId, content, baseRevision)
              }
              onAcknowledgeReread={() => onAcknowledgeNoteReread(activeNote.id)}
              onUpdateSurfaceQty={(blockId, delta) => onUpdateSurfaceQty(activeNote.id, blockId, delta)}
              onOpenPersonalSoftwareEvolution={onOpenPersonalSoftwareEvolution}
              onTriggerSampleConflict={() => onTriggerSampleConflict(activeNote.id)}
              onResolveConflict={(blockId, choice, mergedText) =>
                onResolveConflict(activeNote.id, blockId, choice, mergedText)
              }
            />
          ) : activeTab ? (
            <RightAuxiliaryViews
              kind={activeTab.kind}
              connectionMode={connectionMode}
              daemonClient={daemonClient}
              onShredded410={onShredded410}
              activeSpace={activeSpace}
              notes={notes}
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
            <p className="wb-ctx-note">点击上方「+」打开动态笔记、文件、网页或实况视图。</p>
          )}
        </div>
      </aside>
    </>
  );
}
