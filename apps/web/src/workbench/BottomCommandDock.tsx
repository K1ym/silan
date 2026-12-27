import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ContextWindowRing,
  LiveActivityBar,
  ModelSelector,
  PromptBar,
  type PromptBarSlashCommand,
} from "@silan/ui/ai";
import { Button, Icon, IconButton, Menu, Popover, StatusDot } from "@silan/ui/components";
import type { DockableLiveActivityMode } from "@silan/ui/patterns";
import { ContextWindowPopover } from "./ContextWindowPopover.tsx";
import type {
  ContextWindowSnapshot,
  RightWorkbenchTabKind,
  WorkbenchLiveActivityState,
  WorkbenchNoteItem,
} from "./types.ts";

export interface BottomCommandDockProps {
  promptDraft: string;
  activeExecutorId: string;
  activeSpaceName: string;
  notes: Readonly<Record<string, WorkbenchNoteItem>>;
  liveActivity: WorkbenchLiveActivityState;
  liveDockMode: DockableLiveActivityMode;
  canDockRight: boolean;
  contextPopoverOpen: boolean;
  contextSnapshot: ContextWindowSnapshot;
  onPromptDraftChange: (value: string) => void;
  onSelectExecutor: (executorId: string) => void;
  onSubmitPrompt: (value: string) => void;
  onStopActiveRun: () => void;
  onLiveDockModeChange: (mode: DockableLiveActivityMode) => void;
  onDismissLiveActivity: () => void;
  onOpenArtifactTab: (tabId: string) => void;
  onOpenRightTabByKind: (kind: RightWorkbenchTabKind) => void;
  onOpenMultimodalUpload?: () => void;
  onNewSidechat: () => void;
  onContextPopoverOpenChange: (open: boolean) => void;
  onInspectGrantScope: () => void;
  onRevokeGrant: (grantId: string) => void;
  onHeightChange?: (heightPx: number) => void;
}

const SLASH_COMMANDS: readonly PromptBarSlashCommand[] = [
  { id: "cmd_checklist", command: "/清单", label: "生成每日清单", description: "拆解为可勾选步骤与待办" },
  { id: "cmd_summary", command: "/摘要", label: "提炼核心摘要", description: "整合当前空间笔记要点" },
  { id: "cmd_compare", command: "/对比", label: "生成对比矩阵", description: "将多份参考资料整理成表格" },
  { id: "cmd_note", command: "/笔记", label: "写入动态笔记", description: "将结论写入可共写的 Craft 纸面" },
];

/**
 * Chat-only 16px light-shell PromptBar / Composer (1:1 aligned with Studio v2.6 Demo 01 & Claude Code).
 * Hard boundary: ONLY mounted when `activePrimaryTab === "chat"`.
 * - Bottom-left: '+' (MultimodalUploadDialog & attachments), '@ 引用', '/ 指令', ModelSelector
 * - Bottom-right: bare 16px ContextWindowRing (-> ContextWindowPopover) + physical keycap Send/Stop button
 * - Seamlessly docks under LiveActivityBar when a background run is active.
 */
export function BottomCommandDock({
  promptDraft,
  activeExecutorId,
  activeSpaceName,
  notes,
  liveActivity,
  liveDockMode,
  canDockRight,
  contextPopoverOpen,
  contextSnapshot,
  onPromptDraftChange,
  onSelectExecutor,
  onSubmitPrompt,
  onStopActiveRun,
  onLiveDockModeChange,
  onDismissLiveActivity,
  onOpenArtifactTab,
  onOpenRightTabByKind,
  onOpenMultimodalUpload,
  onNewSidechat,
  onContextPopoverOpenChange,
  onInspectGrantScope,
  onRevokeGrant,
  onHeightChange,
}: BottomCommandDockProps) {
  const isRunning =
    liveActivity.visible &&
    (liveActivity.status === "thinking" || liveActivity.status === "working") &&
    !liveActivity.paused;
  const hasDraft = promptDraft.trim().length > 0;
  const showDockedTop = liveActivity.visible;
  const isDockedRight = liveActivity.visible && liveDockMode === "docked_right" && canDockRight;
  const isInlineExpanded = liveActivity.visible && liveDockMode === "inline_expanded";

  const clampedPct = Math.max(0, Math.min(100, Math.round(contextSnapshot.usagePercent)));
  const isContextWarn = clampedPct >= 75;
  const noteList = useMemo(() => Object.values(notes).slice(0, 6), [notes]);

  // [M5] Keep ContextWindowPopover cleanly floating 8px above the full PromptBar + LiveActivityBar dock
  const outerDockRef = useRef<HTMLDivElement | null>(null);
  const dockShellRef = useRef<HTMLDivElement | null>(null);
  const ctxTriggerWrapRef = useRef<HTMLSpanElement | null>(null);
  const [popoverSideOffset, setPopoverSideOffset] = useState<number>(12);

  useLayoutEffect(() => {
    const el = outerDockRef.current;
    if (!el || !onHeightChange) return;
    const report = () => {
      const h = Math.round(el.getBoundingClientRect().height);
      if (h > 0) onHeightChange(h);
    };
    report();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [onHeightChange]);

  useLayoutEffect(() => {
    const dockEl = dockShellRef.current;
    const triggerEl = ctxTriggerWrapRef.current;
    if (!dockEl || !triggerEl) return;
    const dockRect = dockEl.getBoundingClientRect();
    const triggerRect = triggerEl.getBoundingClientRect();
    if (dockRect.height > 0 && triggerRect.top >= dockRect.top) {
      setPopoverSideOffset(Math.max(12, Math.round(triggerRect.top - dockRect.top) + 8));
    }
  }, [contextPopoverOpen, liveActivity.visible, liveDockMode, promptDraft]);

  const appendToDraft = (token: string) => {
    const next = promptDraft.length > 0 && !promptDraft.endsWith(" ") ? `${promptDraft} ${token}` : `${promptDraft}${token}`;
    onPromptDraftChange(next);
  };

  const promptElement = (
    <PromptBar
      dockedTop={showDockedTop}
      phase={isRunning ? "streaming" : hasDraft ? "ready" : "idle"}
      value={promptDraft}
      onValueChange={onPromptDraftChange}
      onSubmit={({ value }) => onSubmitPrompt(value)}
      onStop={onStopActiveRun}
      slashCommands={SLASH_COMMANDS}
      className="max-w-none"
    >
      <PromptBar.Input
        aria-label="给 Silan 发消息"
        placeholder={isDockedRight ? "继续补充要求或随时插话…" : "继续追问，输入 @ 引用文档或 / 唤起快捷指令…"}
        maxRows={6}
        className="text-[14px]"
      />

      <PromptBar.Toolbar
        leadingSlot={
          <div className="flex flex-wrap items-center gap-1">
            {/* + Menu (MultimodalUploadDialog + attachments + sidechat) */}
            <Menu.Root>
              <Menu.Trigger
                render={
                  <IconButton
                    size="sm"
                    variant="ghost"
                    aria-label="添加附件与更多选项"
                    tooltip="添加本地附件"
                    data-prompt-plus=""
                    className="size-7"
                  >
                    <Icon name="plus" size="xs" />
                  </IconButton>
                }
              />
              <Menu.Portal>
                <Menu.Content side="top" align="start" sideOffset={8} aria-label="指令与附件选项">
                  <Menu.Group>
                    <Menu.GroupLabel>附件与原件 · {activeSpaceName}</Menu.GroupLabel>
                    {onOpenMultimodalUpload ? (
                      <Menu.Item
                        leading={<Icon name="upload" size="xs" />}
                        onSelect={onOpenMultimodalUpload}
                      >
                        上传 PDF / 表格 / 图片
                      </Menu.Item>
                    ) : null}
                    <Menu.Item
                      leading={<Icon name="paperclip" size="xs" />}
                      onSelect={() => onOpenRightTabByKind("files")}
                    >
                      查看挂载目录文件
                    </Menu.Item>
                    <Menu.Item
                      leading={<Icon name="file-text" size="xs" />}
                      onSelect={() => onOpenRightTabByKind("note")}
                    >
                      打开动态笔记
                    </Menu.Item>
                  </Menu.Group>
                  <Menu.Separator />
                  <Menu.Item leading={<Icon name="plus" size="xs" />} onSelect={onNewSidechat}>
                    分流为独立支线对话
                  </Menu.Item>
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>

            {/* @ Reference Quick Picker */}
            <Menu.Root>
              <Menu.Trigger
                render={
                  <button
                    type="button"
                    aria-label="引用本地文档"
                    className="inline-flex h-7 cursor-pointer items-center rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <span>@</span>
                    <span className="hidden sm:inline">&nbsp;引用</span>
                  </button>
                }
              />
              <Menu.Portal>
                <Menu.Content side="top" align="start" sideOffset={8} className="w-56">
                  <Menu.Group>
                    <Menu.GroupLabel>引用本机动态笔记</Menu.GroupLabel>
                    {noteList.length > 0 ? (
                      noteList.map((n) => (
                        <Menu.Item
                          key={n.id}
                          leading={<Icon name="file-text" size="xs" />}
                          onSelect={() => appendToDraft(`@${n.title} `)}
                        >
                          {n.title}
                        </Menu.Item>
                      ))
                    ) : (
                      <Menu.Item leading={<Icon name="file-text" size="xs" />} onSelect={() => appendToDraft("@")}>
                        输入 @ 引用当前空间资料
                      </Menu.Item>
                    )}
                  </Menu.Group>
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>

            {/* / Slash Command Trigger */}
            <button
              type="button"
              aria-label="唤起快捷指令"
              onClick={() => onPromptDraftChange(promptDraft.startsWith("/") ? promptDraft : "/")}
              className="inline-flex h-7 cursor-pointer items-center rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <span>/</span>
              <span className="hidden sm:inline">&nbsp;指令</span>
            </button>

            <span className="mx-0.5 hidden h-3.5 w-px bg-border sm:inline-block" aria-hidden="true" />

            <ModelSelector
              value={activeExecutorId}
              onValueChange={onSelectExecutor}
              side="top"
              className="max-w-[152px]"
            />
          </div>
        }
        trailingSlot={
          <div className="flex items-center gap-1.5">
            <span ref={ctxTriggerWrapRef} className="inline-flex">
              <Popover.Root open={contextPopoverOpen} onOpenChange={onContextPopoverOpenChange}>
                <Popover.Trigger
                  render={
                    <ContextWindowRing
                      percent={clampedPct}
                      usageLabel={contextSnapshot.memorySummary}
                      aria-label={`当前上下文 ${clampedPct}%，查看协作与权限浮窗`}
                      aria-expanded={contextPopoverOpen}
                      data-ctx-trigger=""
                      data-ctx-warn={isContextWarn ? "true" : "false"}
                    />
                  }
                />
                <Popover.Portal>
                  <Popover.Content
                    size="md"
                    side="top"
                    align="end"
                    sideOffset={popoverSideOffset}
                    aria-label="协作与上下文浮窗"
                  >
                    <ContextWindowPopover
                      snapshot={contextSnapshot}
                      onStartFreshThread={() => {
                        onContextPopoverOpenChange(false);
                        onNewSidechat();
                      }}
                      onInspectGrantScope={() => {
                        onContextPopoverOpenChange(false);
                        onInspectGrantScope();
                      }}
                      onRevokeGrant={onRevokeGrant}
                    />
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            </span>

            <PromptBar.SubmitOrStopButton
              sendLabel="发送消息"
              stopLabel="立即停止任务"
              stoppingLabel="正在停止"
            />
          </div>
        }
      />
    </PromptBar>
  );

  return (
    <div
      ref={outerDockRef}
      data-bottom-dock=""
      className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-background via-background/85 to-transparent px-4 pt-6 pb-3 sm:px-6 sm:pb-4"
    >
      <div ref={dockShellRef} className="pointer-events-auto mx-auto w-full max-w-[680px]">
        {liveActivity.visible ? (
          isDockedRight ? (
            <LiveActivityBar.Dock>
              <div
                data-live-docked-strip=""
                className="flex h-9 items-center justify-between gap-2 px-3.5 text-xs text-muted-foreground"
              >
                <span className="inline-flex min-w-0 items-center gap-2">
                  <StatusDot status={liveActivity.status} showLabel={false} />
                  <span className="truncate font-medium text-foreground">
                    {isRunning
                      ? `右侧实况运行中 · ${liveActivity.elapsedLabel}`
                      : `右侧实况已停靠 · ${liveActivity.elapsedLabel}`}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  data-undock-strip-btn=""
                  onClick={() => onLiveDockModeChange("inline_expanded")}
                >
                  放回底栏
                </Button>
              </div>
              {promptElement}
            </LiveActivityBar.Dock>
          ) : (
            <LiveActivityBar.Dock>
              <LiveActivityBar
                status={liveActivity.status}
                expanded={isInlineExpanded}
                onExpandedChange={(open) =>
                  onLiveDockModeChange(open ? "inline_expanded" : "collapsed")
                }
                stepLabel={liveActivity.stepLabel}
                expandedTitle={liveActivity.title}
                elapsedLabel={liveActivity.elapsedLabel}
                scopeLabel={liveActivity.scopeLabel}
                paused={liveActivity.paused}
                docked
                dockMode="inline_expanded"
                onDockModeChange={canDockRight ? (mode) => onLiveDockModeChange(mode) : undefined}
                quickAction={
                  liveActivity.status === "done" && liveActivity.artifactTabId
                    ? {
                        label: "打开原件",
                        onClick: () => onOpenArtifactTab(liveActivity.artifactTabId!),
                      }
                    : undefined
                }
                onDismiss={liveActivity.status === "done" ? onDismissLiveActivity : undefined}
              >
                <LiveActivityBar.Panel
                  steps={liveActivity.steps}
                  onStop={isRunning ? onStopActiveRun : undefined}
                  onOpenArtifact={
                    liveActivity.artifactTabId
                      ? () => onOpenArtifactTab(liveActivity.artifactTabId!)
                      : undefined
                  }
                  footerActionsSlot={
                    canDockRight ? (
                      <>
                        {isRunning ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            data-live-action="pause"
                            onClick={onStopActiveRun}
                          >
                            暂停
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="secondary"
                          data-dock-right-btn=""
                          onClick={() => onLiveDockModeChange("docked_right")}
                        >
                          停靠右侧
                        </Button>
                        {liveActivity.artifactTabId ? (
                          <Button
                            size="sm"
                            variant="primary"
                            data-live-action="open-artifact"
                            onClick={() => onOpenArtifactTab(liveActivity.artifactTabId!)}
                          >
                            直达原件
                          </Button>
                        ) : null}
                      </>
                    ) : undefined
                  }
                />
              </LiveActivityBar>
              {promptElement}
            </LiveActivityBar.Dock>
          )
        ) : (
          promptElement
        )}
      </div>
    </div>
  );
}
