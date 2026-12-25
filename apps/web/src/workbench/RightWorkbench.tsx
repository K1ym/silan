import { useEffect, useRef } from "react";
import { Icon, IconButton, Menu, SplitPane, StatusDot, type IconName } from "@silan/ui";
import { RightAuxiliaryViews } from "./RightAuxiliaryViews.tsx";
import { RightNoteView } from "./RightNoteView.tsx";
import type {
  LiveViewLayer,
  RightWorkbenchTabItem,
  RightWorkbenchTabKind,
  WorkbenchArtifactItem,
  WorkbenchBrowserModel,
  WorkbenchFileItem,
  WorkbenchLiveActivityState,
  WorkbenchNoteItem,
} from "./types.ts";

export interface RightWorkbenchProps {
  open: boolean;
  canDockRight: boolean;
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
  onSaveNoteParagraph: (noteId: string, blockId: string, content: string) => void;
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
  onSelectFile: (fileId: string) => void;
  onToggleBrowserTakeover: () => void;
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
};

/**
 * Craft 3.7.4 cool-mineral multi-content Right Workbench:
 * - #S1 = A: collapsed by default, smooth on-demand expand (400px, resizable 340–640px).
 * - #S2 = A: free plain multi-tabs with MRU close fallback.
 * - @container right-workbench (max-width: 460px) protects narrow widths from cramped 409 diff columns.
 */
export function RightWorkbench({
  open,
  canDockRight,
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
  onSelectFile,
  onToggleBrowserTakeover,
  onLiveViewLayerChange,
  onToggleLiveTerminal,
  onUndockLiveToBottom,
  onStopActiveRun,
}: RightWorkbenchProps) {
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null;
  const tabsListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open || !activeTab) return;
    const el = tabsListRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  }, [open, activeTab?.id]);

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
          <div ref={tabsListRef} className="wb-right-tabs" role="tablist" aria-label="右侧工作台页签">
            {tabs.map((tab) => {
              const selected = activeTab?.id === tab.id;
              return (
                <div key={tab.id} role="presentation" style={{ display: "inline-flex", alignItems: "stretch" }}>
                  <button
                    type="button"
                    role="tab"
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
                    <span>{tab.title}</span>
                    {tab.closable !== false ? (
                      <span
                        role="button"
                        tabIndex={0}
                        aria-label={`关闭 ${tab.title}`}
                        className="wb-right-tab-close"
                        data-close-tab={tab.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          onCloseTab(tab.id);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            e.stopPropagation();
                            onCloseTab(tab.id);
                          }
                        }}
                      >
                        <Icon name="x" size="xs" />
                      </span>
                    ) : null}
                  </button>
                </div>
              );
            })}
          </div>

          <div className="wb-right-actions">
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
              note={activeNote}
              onTabChange={(t) => onNoteSubTabChange(activeNote.id, t)}
              onSaveParagraph={(blockId, content) => onSaveNoteParagraph(activeNote.id, blockId, content)}
              onAcknowledgeReread={() => onAcknowledgeNoteReread(activeNote.id)}
              onUpdateSurfaceQty={(blockId, delta) => onUpdateSurfaceQty(activeNote.id, blockId, delta)}
              onTriggerSampleConflict={() => onTriggerSampleConflict(activeNote.id)}
              onResolveConflict={(blockId, choice, mergedText) =>
                onResolveConflict(activeNote.id, blockId, choice, mergedText)
              }
            />
          ) : activeTab ? (
            <RightAuxiliaryViews
              kind={activeTab.kind}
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
              onSelectFile={onSelectFile}
              onToggleBrowserTakeover={onToggleBrowserTakeover}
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
