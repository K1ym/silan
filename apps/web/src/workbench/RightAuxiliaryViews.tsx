import { Suspense, lazy } from "react";
import {
  AiSourceIcon,
  Badge,
  Button,
  Icon,
  ListRow,
  SegmentedControl,
  StatusDot,
  ToolProgress,
} from "@silan/ui";
import { RightContextView } from "./RightContextView.tsx";
import type { SilanDaemonClient } from "../transport/daemon-client.ts";
import type { W3bShredded410Handler } from "../transport/w3b-client.ts";
import type {
  ConnectionMode,
  ContextWindowSnapshot,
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
  contextSnapshot?: ContextWindowSnapshot;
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
  onOpenNoteById?: (noteId: string) => void;
  onOpenArtifactTab?: () => void;
  onRevokeGrant?: (grantId: string) => void;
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

export function RightAuxiliaryViews({
  kind,
  connectionMode = "offline_demo",
  daemonClient,
  onShredded410,
  activeSpace = null,
  notes = {},
  contextSnapshot,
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
  onOpenNoteById,
  onOpenArtifactTab,
  onRevokeGrant,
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
  if (kind === "context" && contextSnapshot) {
    return (
      <RightContextView
        activeSpace={activeSpace}
        notes={notes}
        contextSnapshot={contextSnapshot}
        onOpenNoteTab={(noteId) => onOpenNoteById?.(noteId)}
        onOpenArtifactTab={() => onOpenArtifactTab?.()}
        onRevokeGrant={(grantId) => onRevokeGrant?.(grantId)}
        onOpenPersonalSoftwareEvolution={onOpenPersonalSoftwareEvolution}
      />
    );
  }

  if (kind === "canvas" && daemonClient) {
    return (
      <div data-right-view="canvas" className="h-full min-h-0 w-full">
        <Suspense
          fallback={
            <p className="p-5 text-xs text-muted-foreground">正在按需加载无边画布引擎…</p>
          }
        >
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
    const visibleRows = artifact.rows.filter((row) =>
      row.filterTags.includes(artifact.activeFilter),
    );
    return (
      <div className="h-full overflow-y-auto bg-surface-subtle/50 p-4">
        <section
          className="flex flex-col gap-3.5 rounded-[14px] border border-border/80 bg-card p-4 shadow-card"
          aria-label={artifact.title}
          data-right-view="artifact"
        >
          <div className="flex flex-wrap items-start justify-between gap-2.5">
            <div className="min-w-0">
              <div className="text-sm font-semibold text-foreground">{artifact.title}</div>
              <div className="mt-0.5 text-xs text-muted-foreground">{artifact.subtitle}</div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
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

          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="方案筛选">
            {artifact.filters.map((filter) => {
              const active = artifact.activeFilter === filter;
              return (
                <button
                  key={filter}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onArtifactFilterChange(filter)}
                  className={`cursor-pointer rounded-md border px-2.5 py-1 text-xs transition-colors ${
                    active
                      ? "border-border-strong bg-fill-active font-medium text-foreground"
                      : "border-border/70 bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                  }`}
                >
                  {filter}
                </button>
              );
            })}
          </div>

          <div className="overflow-x-auto rounded-lg border border-border/70">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border/70 bg-surface-subtle">
                  {artifact.columns.map((col) => (
                    <th
                      key={col.key}
                      className={`px-3 py-2 font-medium text-muted-foreground ${
                        col.numeric ? "text-right tabular-nums" : ""
                      }`}
                    >
                      {col.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {visibleRows.map((row) => (
                  <tr key={row.id} className="hover:bg-accent/50">
                    {artifact.columns.map((col, idx) => (
                      <td
                        key={col.key}
                        className={`px-3 py-2.5 text-foreground ${
                          col.numeric ? "text-right font-mono tabular-nums" : ""
                        }`}
                      >
                        <span>{row.cells[col.key]}</span>
                        {idx === 0 && row.recommended ? (
                          <Badge variant="outline" tone="neutral" className="ml-1.5">
                            推荐
                          </Badge>
                        ) : null}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="text-xs leading-relaxed text-muted-foreground">
            {artifact.sourceCaption}
          </div>
        </section>
      </div>
    );
  }

  if (kind === "files") {
    const activeFile = files.find((f) => f.id === selectedFileId) ?? files[0] ?? null;
    return (
      <div className="h-full overflow-y-auto bg-surface-subtle/50 p-4">
        <section
          className="flex flex-col gap-3.5 rounded-[14px] border border-border/80 bg-card p-4 shadow-card"
          aria-label="挂载目录与文件预览"
          data-right-view="files"
        >
          <div>
            <div className="text-sm font-semibold text-foreground">{mountedFolderLabel}</div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              {files.length} 份文件 · {activeGrantTermLabel ?? "仅只读查看"}
            </div>
          </div>

          <div role="list" aria-label="目录文件列表" className="flex flex-col gap-0.5">
            {files.map((file) => (
              <ListRow
                key={file.id}
                density="compact"
                selected={activeFile?.id === file.id}
                onSelect={() => onSelectFile(file.id)}
                leading={<AiSourceIcon spec={file.sourceIcon} size={16} />}
                meta={
                  <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    {file.sizeLabel}
                  </span>
                }
              >
                <ListRow.Title>{file.name}</ListRow.Title>
              </ListRow>
            ))}
          </div>

          {activeFile ? (
            <div className="flex flex-col gap-2 rounded-xl border border-border/75 bg-surface-subtle/70 p-3.5">
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span className="truncate font-medium text-foreground">
                  只读预览 · {activeFile.name}
                </span>
                <span className="shrink-0">{activeFile.updatedLabel}</span>
              </div>
              <pre className="m-0 max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground/90">
                {activeFile.previewText}
              </pre>
            </div>
          ) : null}
        </section>
      </div>
    );
  }

  if (kind === "browser") {
    return (
      <div className="h-full overflow-y-auto bg-surface-subtle/50 p-4">
        <section
          className="flex flex-col gap-3.5 rounded-[14px] border border-border/80 bg-card p-4 shadow-card"
          aria-label="外部网页只读与接管视图"
          data-right-view="browser"
        >
          <div className="flex items-center gap-2">
            <div
              className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-border/80 bg-surface-subtle px-2.5 text-xs text-muted-foreground"
              title={browser.url}
            >
              <Icon name="lock" size="xs" />
              <span className="truncate font-mono text-[11.5px]">{browser.url}</span>
            </div>
            <Button size="sm" variant="secondary" onClick={onToggleBrowserTakeover}>
              {browser.takenOver ? "交还只读" : "接管"}
            </Button>
          </div>

          <div
            role="status"
            data-browser-taint=""
            className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
              browser.takenOver
                ? "border-border-strong bg-surface-subtle text-foreground"
                : "border-border/80 bg-primary text-primary-foreground"
            }`}
          >
            <Icon name="alert-triangle" size="xs" />
            <span>
              {browser.takenOver
                ? "当前由你人工接管操作 · Silan 已暂停读取此网页"
                : browser.taintNotice}
            </span>
          </div>

          <div className="text-sm font-semibold text-foreground">{browser.title}</div>
          <div className="flex flex-col gap-2">
            {browser.items.map((item) => (
              <div
                key={item.id}
                className="flex flex-col gap-1 rounded-xl border border-border/75 bg-surface-subtle/70 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">{item.title}</span>
                  <span className="font-mono text-xs tabular-nums text-foreground">
                    {item.price}
                  </span>
                </div>
                <div className="text-xs leading-relaxed text-muted-foreground">{item.note}</div>
              </div>
            ))}
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto bg-surface-subtle/50 p-4">
      <section
        className="flex flex-col gap-3.5 rounded-[14px] border border-border/80 bg-card p-4 shadow-card"
        aria-label="实况电脑与按需终端视图"
        data-right-view="live_view"
      >
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <StatusDot status={liveActivity.status} showLabel={false} />
            <div className="text-sm font-semibold text-foreground">
              {liveActivity.status === "done"
                ? `本轮实况已完成 · ${liveActivity.deviceName}`
                : liveActivity.status === "error"
                  ? `执行需要人工处理 · ${liveActivity.deviceName}`
                  : liveActivity.status === "waiting"
                    ? `等待你确认后继续 · ${liveActivity.deviceName}`
                    : `Silan 正在处理 · ${liveActivity.deviceName}`}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-muted-foreground">{liveActivity.scopeLabel}</div>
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
            <div className="flex flex-col gap-1.5 rounded-xl border border-border/75 bg-surface-subtle/70 p-3">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>可视化画面摘要</span>
                <span className="font-mono tabular-nums">{liveActivity.elapsedLabel}</span>
              </div>
              <div className="text-xs font-semibold text-foreground">{liveActivity.title}</div>
              <p className="m-0 text-xs leading-relaxed text-muted-foreground">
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

            <div
              className="overflow-hidden rounded-xl border border-border/75 bg-surface-subtle/60"
              data-raw-terminal-drawer=""
            >
              <button
                type="button"
                aria-expanded={liveTerminalExpanded}
                data-terminal-toggle=""
                onClick={onToggleLiveTerminal}
                className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <span>按需展开原始终端记录（默认收起，不打扰阅读）</span>
                <Icon name={liveTerminalExpanded ? "chevron-up" : "chevron-down"} size="xs" />
              </button>
              {liveTerminalExpanded ? (
                <pre
                  data-terminal-pre=""
                  className="m-0 max-h-52 overflow-auto border-t border-border/70 bg-background p-3 font-mono text-[11.5px] leading-relaxed text-foreground"
                >
                  {liveActivity.terminalLines.join("\n")}
                </pre>
              ) : null}
            </div>
          </>
        ) : (
          <div
            className="overflow-hidden rounded-xl border border-border/75 bg-background"
            data-raw-terminal-view=""
          >
            <pre className="m-0 max-h-72 overflow-auto p-3 font-mono text-[11.5px] leading-relaxed text-foreground">
              {liveActivity.terminalLines.join("\n")}
            </pre>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/65 pt-3">
          <Button size="sm" variant="ghost" data-undock-live-btn="" onClick={onUndockLiveToBottom}>
            放回底栏
          </Button>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              data-live-takeover-btn=""
              onClick={onTakeoverLiveControl}
            >
              {liveActivity.takenOver ? "已人工接管" : "接管控制"}
            </Button>
            {(liveActivity.status === "working" || liveActivity.status === "thinking") &&
            !liveActivity.paused ? (
              <Button size="sm" variant="primary" data-live-stop-btn="" onClick={onStopActiveRun}>
                暂停任务
              </Button>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );
}
