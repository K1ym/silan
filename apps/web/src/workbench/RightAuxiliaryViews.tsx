import { Suspense, lazy } from "react";
import {
  AiSourceIcon,
  Button,
  Icon,
  ListRow,
  SegmentedControl,
  StatusDot,
  ToolProgress,
} from "@silan/ui";
import { cx } from "@silan/ui/foundation";
import type { SilanDaemonClient } from "../transport/daemon-client.ts";
import type { W3bShredded410Handler } from "../transport/w3b-client.ts";
import type {
  ConnectionMode,
  LiveViewLayer,
  RightWorkbenchTabKind,
  WorkbenchArtifactItem,
  WorkbenchBrowserModel,
  WorkbenchFileItem,
  WorkbenchLiveActivityState,
  WorkbenchNoteItem,
  WorkbenchSpaceItem,
} from "./types.ts";

const InfiniteCanvasView = lazy(() =>
  import("../features/canvas/InfiniteCanvasView.tsx").then((m) => ({
    default: m.InfiniteCanvasView,
  })),
);

export interface RightAuxiliaryViewsProps {
  kind: RightWorkbenchTabKind;
  connectionMode?: ConnectionMode;
  daemonClient?: SilanDaemonClient;
  onShredded410?: W3bShredded410Handler;
  activeSpace?: WorkbenchSpaceItem | null;
  notes?: Readonly<Record<string, WorkbenchNoteItem>>;
  mountedFolderLabel: string;
  artifact: WorkbenchArtifactItem;
  files: readonly WorkbenchFileItem[];
  selectedFileId: string | null;
  browser: WorkbenchBrowserModel;
  liveActivity: WorkbenchLiveActivityState;
  liveViewLayer: LiveViewLayer;
  liveTerminalExpanded: boolean;
  activeGrantTermLabel: string | null;
  onArtifactFilterChange: (filter: string) => void;
  onWriteArtifactToNote: () => void;
  onOpenPersonalSoftwareEvolution?: () => void;
  onOpenRightTab?: (tabId: string) => void;
  onNotify?: (message: string) => void;
  onSelectFile: (fileId: string) => void;
  onToggleBrowserTakeover: () => void;
  onTakeoverLiveControl: () => void;
  onLiveViewLayerChange: (layer: LiveViewLayer) => void;
  onToggleLiveTerminal: () => void;
  onUndockLiveToBottom: () => void;
  onStopActiveRun: () => void;
}

/**
 * Right workbench auxiliary first-class content views:
 * ② Artifacts / SurfaceSpec matrix
 * ③ Mounted Files (silent-hide source icon when missing)
 * ④ Browser (restrained dark #26282D taint bar, zero orange slab, one-click Takeover)
 * ⑤ Live Computer View & Terminal (#S4 = A visual steps primary, raw terminal collapsed on demand)
 */
export function RightAuxiliaryViews({
  kind,
  connectionMode = "offline_demo",
  daemonClient,
  onShredded410,
  activeSpace = null,
  notes = {},
  mountedFolderLabel,
  artifact,
  files,
  selectedFileId,
  browser,
  liveActivity,
  liveViewLayer,
  liveTerminalExpanded,
  activeGrantTermLabel,
  onArtifactFilterChange,
  onWriteArtifactToNote,
  onOpenPersonalSoftwareEvolution,
  onOpenRightTab,
  onNotify,
  onSelectFile,
  onToggleBrowserTakeover,
  onTakeoverLiveControl,
  onLiveViewLayerChange,
  onToggleLiveTerminal,
  onUndockLiveToBottom,
  onStopActiveRun,
}: RightAuxiliaryViewsProps) {
  if (kind === "canvas" && daemonClient) {
    return (
      <div data-right-view="canvas" style={{ height: "100%" }}>
        <Suspense fallback={<p className="wb-ctx-note">正在按需加载无边画布引擎…</p>}>
          <InfiniteCanvasView
            connectionMode={connectionMode}
            daemonClient={daemonClient}
            onShredded410={onShredded410}
            activeSpace={activeSpace}
            notes={notes}
            compact
            onOpenRightTab={onOpenRightTab}
            onNotify={onNotify ?? (() => {})}
          />
        </Suspense>
      </div>
    );
  }

  if (kind === "artifact") {
    const visibleRows = artifact.rows.filter((row) => row.filterTags.includes(artifact.activeFilter));
    return (
      <section className="wb-section-card" aria-label={artifact.title} data-right-view="artifact">
        <div className="wb-surface-head">
          <div>
            <div className="wb-surface-title">{artifact.title}</div>
            <div className="wb-surface-formula">{artifact.subtitle}</div>
          </div>
          <div className="w3b-action-group">
            {onOpenPersonalSoftwareEvolution ? (
              <Button
                size="sm"
                variant="ghost"
                data-artifact-open-c1=""
                onClick={onOpenPersonalSoftwareEvolution}
              >
                规则演进…
              </Button>
            ) : null}
            <Button size="sm" variant="secondary" onClick={onWriteArtifactToNote}>
              写回笔记
            </Button>
          </div>
        </div>

        <div className="wb-filter-pills" role="group" aria-label="比价口径筛选">
          {artifact.filters.map((filter) => (
            <button
              key={filter}
              type="button"
              className="wb-filter-pill"
              aria-pressed={artifact.activeFilter === filter}
              onClick={() => onArtifactFilterChange(filter)}
            >
              {filter}
            </button>
          ))}
        </div>

        <div className="wb-table-wrap">
          <table className="wb-table">
            <thead>
              <tr>
                {artifact.columns.map((col) => (
                  <th key={col.key} className={col.numeric ? "is-num" : undefined}>
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => (
                <tr key={row.id}>
                  {artifact.columns.map((col, idx) => (
                    <td key={col.key} className={col.numeric ? "is-num" : undefined}>
                      {row.cells[col.key]}
                      {idx === 0 && row.recommended ? <span className="wb-table-rec">推荐</span> : null}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="wb-ctx-note">{artifact.sourceCaption}</div>
      </section>
    );
  }

  if (kind === "files") {
    const activeFile = files.find((f) => f.id === selectedFileId) ?? files[0] ?? null;
    return (
      <section className="wb-section-card" aria-label="挂载目录与文件预览" data-right-view="files">
        <div className="wb-surface-head">
          <div>
            <div className="wb-surface-title">{mountedFolderLabel}</div>
            <div className="wb-surface-formula">
              {files.length} 份文件 · {activeGrantTermLabel ?? "仅只读查看"}
            </div>
          </div>
        </div>

        <div role="list" aria-label="目录文件列表">
          {files.map((file) => (
            <ListRow
              key={file.id}
              density="compact"
              selected={activeFile?.id === file.id}
              onSelect={() => onSelectFile(file.id)}
              leading={<AiSourceIcon spec={file.sourceIcon} size={16} />}
              meta={<span className="wb-ctx-tabular">{file.sizeLabel}</span>}
            >
              <ListRow.Title>{file.name}</ListRow.Title>
            </ListRow>
          ))}
        </div>

        {activeFile ? (
          <div className="wb-subtle-box">
            <div className="wb-ctx-sec-head" style={{ marginBottom: 6 }}>
              <span>只读预览 · {activeFile.name}</span>
              <span>{activeFile.updatedLabel}</span>
            </div>
            <pre className="wb-file-preview">{activeFile.previewText}</pre>
          </div>
        ) : null}
      </section>
    );
  }

  if (kind === "browser") {
    return (
      <section className="wb-section-card" aria-label="外部网页只读与接管视图" data-right-view="browser">
        <div className="wb-browser-bar">
          <div className="wb-browser-addr" title={browser.url}>
            <Icon name="lock" size="xs" />
            <span className="wb-source-touch-label">{browser.url}</span>
          </div>
          <Button size="sm" variant="secondary" onClick={onToggleBrowserTakeover}>
            {browser.takenOver ? "交还只读" : "接管"}
          </Button>
        </div>

        <div
          className={cx("wb-browser-taint", browser.takenOver && "is-takeover")}
          role="status"
          data-browser-taint=""
        >
          <Icon name="alert-triangle" size="xs" />
          <span>
            {browser.takenOver
              ? "当前由你人工接管操作 · Silan 已暂停读取此网页"
              : browser.taintNotice}
          </span>
        </div>

        <div className="wb-surface-title">{browser.title}</div>
        <div className="wb-browser-cards">
          {browser.items.map((item) => (
            <div key={item.id} className="wb-subtle-box">
              <div className="wb-surface-title">{item.title}</div>
              <div className="wb-ctx-tabular">{item.price}</div>
              <div className="wb-ctx-note">{item.note}</div>
            </div>
          ))}
        </div>
      </section>
    );
  }

  // ⑤ Live Computer View & Terminal (#S4 = A locked)
  return (
    <section className="wb-section-card" aria-label="实况电脑与按需终端视图" data-right-view="live_view">
      <div className="wb-live-head">
        <div className="wb-live-head-top">
          <StatusDot status={liveActivity.status} showLabel={false} />
          <div className="wb-surface-title">
            {liveActivity.status === "done"
              ? `本轮实况已完成 · ${liveActivity.deviceName}`
              : liveActivity.status === "error"
                ? `执行需要人工处理 · ${liveActivity.deviceName}`
                : liveActivity.status === "waiting"
                  ? `等待你确认后继续 · ${liveActivity.deviceName}`
                  : `Silan 正在处理 · ${liveActivity.deviceName}`}
          </div>
        </div>

        <div className="wb-live-head-sub">
          <div className="wb-surface-formula">{liveActivity.scopeLabel}</div>
          <SegmentedControl.Root
            variant="recessed"
            size="sm"
            aria-label="实况呈现层级"
            value={liveViewLayer}
            onValueChange={(val) => onLiveViewLayerChange(val as LiveViewLayer)}
          >
            <SegmentedControl.Item value="visual_steps">步骤实况</SegmentedControl.Item>
            <SegmentedControl.Item value="raw_terminal">原始终端</SegmentedControl.Item>
          </SegmentedControl.Root>
        </div>
      </div>

      {liveViewLayer === "visual_steps" ? (
        <>
          <div className="wb-subtle-box">
            <div className="wb-ctx-sec-head" style={{ marginBottom: 6 }}>
              <span>可视化画面摘要</span>
              <span className="wb-ctx-tabular">{liveActivity.elapsedLabel}</span>
            </div>
            <div className="wb-surface-title">{liveActivity.title}</div>
            <p className="wb-ctx-note">
              按人类可读步骤实时追踪本机操作进展；原始命令记录默认折叠，需要排障时再展开。
            </p>
          </div>

          <ToolProgress>
            {liveActivity.steps.map((step, idx) => (
              <ToolProgress.Step
                key={step.id}
                status={
                  step.state === "done"
                    ? "complete"
                    : step.state === "active"
                      ? "active"
                      : step.state === "error"
                        ? "error"
                        : "pending"
                }
                title={step.label}
                sourceIcon={step.sourceIcon}
                isLast={idx === liveActivity.steps.length - 1}
              />
            ))}
          </ToolProgress>

          {/* #S4 = A: Raw terminal collapsed by default under visual steps */}
          <div className="wb-terminal-drawer" data-raw-terminal-drawer="">
            <button
              type="button"
              className="wb-terminal-toggle"
              aria-expanded={liveTerminalExpanded}
              onClick={onToggleLiveTerminal}
            >
              <span>按需展开原始终端记录（默认收起，不打扰阅读）</span>
              <Icon name={liveTerminalExpanded ? "chevron-up" : "chevron-down"} size="xs" />
            </button>
            {liveTerminalExpanded ? (
              <pre className="wb-terminal-pre">{liveActivity.terminalLines.join("\n")}</pre>
            ) : null}
          </div>
        </>
      ) : (
        <div className="wb-terminal-drawer" data-raw-terminal-view="">
          <pre className="wb-terminal-pre">{liveActivity.terminalLines.join("\n")}</pre>
        </div>
      )}

      <div className="wb-live-footer">
        <Button size="sm" variant="ghost" data-undock-live-btn="" onClick={onUndockLiveToBottom}>
          放回底栏
        </Button>
        <div className="wb-live-footer-right">
          <Button size="sm" variant="secondary" data-live-takeover-btn="" onClick={onTakeoverLiveControl}>
            {liveActivity.takenOver ? "已人工接管" : "接管控制"}
          </Button>
          {(liveActivity.status === "working" || liveActivity.status === "thinking") && !liveActivity.paused ? (
            <Button size="sm" variant="primary" data-live-stop-btn="" onClick={onStopActiveRun}>
              暂停任务
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
