import {
  Button,
  Icon,
  IconButton,
  LiveActivityBar,
  Menu,
  PromptBar,
  StatusDot,
  type DockableLiveActivityMode,
} from "@silan/ui";
import { MobilePillNav } from "./NavigationRail.tsx";
import type { PrimaryNavTabId, RightWorkbenchTabKind, WorkbenchLiveActivityState } from "./types.ts";

export interface BottomCommandDockProps {
  promptDraft: string;
  promptModeLabel: string;
  promptRouteLabel: string;
  activeSpaceName: string;
  liveActivity: WorkbenchLiveActivityState;
  liveDockMode: DockableLiveActivityMode;
  canDockRight: boolean;
  activePrimaryTab: PrimaryNavTabId;
  hasUnreadFeed: boolean;
  onPromptDraftChange: (value: string) => void;
  onSubmitPrompt: (value: string) => void;
  onStopActiveRun: () => void;
  onLiveDockModeChange: (mode: DockableLiveActivityMode) => void;
  onDismissLiveActivity: () => void;
  onOpenArtifactTab: (tabId: string) => void;
  onOpenRightTabByKind: (kind: RightWorkbenchTabKind) => void;
  onOpenMultimodalUpload?: () => void;
  onSelectPromptMode: (modeLabel: string) => void;
  onSelectPromptRoute: (routeLabel: string) => void;
  onNewSidechat: () => void;
  onVoiceHint: () => void;
  onSelectPrimaryTab: (tab: PrimaryNavTabId) => void;
}

/**
 * Bottom Muse ultra-slim single-row PromptBar + Manus 2.0 3-state continuous R20 hull
 * + Mobile 390px floating 5-icon pill bar (zero permanent 3-dropdown toolbar, zero blur).
 */
export function BottomCommandDock({
  promptDraft,
  promptModeLabel,
  promptRouteLabel,
  activeSpaceName,
  liveActivity,
  liveDockMode,
  canDockRight,
  activePrimaryTab,
  hasUnreadFeed,
  onPromptDraftChange,
  onSubmitPrompt,
  onStopActiveRun,
  onLiveDockModeChange,
  onDismissLiveActivity,
  onOpenArtifactTab,
  onOpenRightTabByKind,
  onOpenMultimodalUpload,
  onSelectPromptMode,
  onSelectPromptRoute,
  onNewSidechat,
  onVoiceHint,
  onSelectPrimaryTab,
}: BottomCommandDockProps) {
  const isRunning =
    liveActivity.visible &&
    (liveActivity.status === "thinking" || liveActivity.status === "working") &&
    !liveActivity.paused;
  const hasDraft = promptDraft.trim().length > 0;
  const showDockedTop = liveActivity.visible;
  const isDockedRight = liveActivity.visible && liveDockMode === "docked_right" && canDockRight;
  const isInlineExpanded = liveActivity.visible && liveDockMode === "inline_expanded";

  const promptElement = (
    <PromptBar
      dockedTop={showDockedTop}
      phase={isRunning ? "streaming" : hasDraft ? "ready" : "idle"}
      value={promptDraft}
      onValueChange={onPromptDraftChange}
      onSubmit={({ value }) => onSubmitPrompt(value)}
      onStop={onStopActiveRun}
    >
      <div className="wb-prompt-single-row">
        <Menu.Root>
          <Menu.Trigger
            render={
              <IconButton size="sm" shape="circle" aria-label="添加附件与更多选项" tooltip="添加附件与更多选项" data-prompt-plus="">
                <Icon name="plus" size="sm" />
              </IconButton>
            }
          />
          <Menu.Portal>
            <Menu.Content side="top" align="start" sideOffset={8} aria-label="指令与附件选项">
              <Menu.Group>
                <Menu.GroupLabel>附件与原件</Menu.GroupLabel>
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
                  添加文件或照片
                </Menu.Item>
                <Menu.Item
                  leading={<Icon name="file-text" size="xs" />}
                  onSelect={() => onOpenRightTabByKind("note")}
                >
                  引用动态笔记
                </Menu.Item>
              </Menu.Group>
              <Menu.Separator />
              <Menu.Group>
                <Menu.GroupLabel>当前空间 · {activeSpaceName}</Menu.GroupLabel>
                <Menu.Item
                  leading={<Icon name="sliders" size="xs" />}
                  onSelect={() =>
                    onSelectPromptMode(promptModeLabel === "标准整理" ? "深度核对" : "标准整理")
                  }
                >
                  整理方式：{promptModeLabel}
                </Menu.Item>
                <Menu.Item
                  leading={<Icon name="layers" size="xs" />}
                  onSelect={() =>
                    onSelectPromptRoute(promptRouteLabel === "自动路由" ? "仅本机处理" : "自动路由")
                  }
                >
                  处理偏好：{promptRouteLabel}
                </Menu.Item>
              </Menu.Group>
              <Menu.Separator />
              <Menu.Item leading={<Icon name="plus" size="xs" />} onSelect={onNewSidechat}>
                分流为独立支线对话
              </Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>

        <div className="wb-prompt-input-wrap">
          <PromptBar.Input
            aria-label="给 Silan 发消息"
            placeholder={isDockedRight ? "继续补充要求或随时插话…" : "继续告诉 Silan…"}
            maxRows={6}
          />
          {promptModeLabel !== "标准整理" ? (
            <span className="wb-prompt-mode-tag">{promptModeLabel}</span>
          ) : null}
        </div>

        <div className="wb-prompt-actions">
          {!isRunning && !hasDraft ? (
            <IconButton
              size="sm"
              shape="circle"
              aria-label="语音输入"
              tooltip="语音输入"
              data-prompt-mic=""
              onClick={onVoiceHint}
            >
              <Icon name="mic" size="sm" />
            </IconButton>
          ) : (
            <PromptBar.SubmitOrStopButton
              sendLabel="发送消息"
              stopLabel="立即停止任务"
              stoppingLabel="正在停止"
            />
          )}
        </div>
      </div>
    </PromptBar>
  );

  return (
    <div className="wb-dock-wrap" data-bottom-dock="">
      <div className="wb-dock-anchor">
        {liveActivity.visible ? (
          isDockedRight ? (
            <LiveActivityBar.Dock>
              <div className="wb-docked-strip" data-live-docked-strip="">
                <span className="wb-docked-strip-left">
                  <StatusDot status={liveActivity.status} showLabel={false} />
                  <span className="wb-docked-strip-title">
                    {isRunning ? `右侧实况运行中 · ${liveActivity.elapsedLabel}` : `右侧实况已停靠 · ${liveActivity.elapsedLabel}`}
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
                onDockModeChange={
                  canDockRight ? (mode) => onLiveDockModeChange(mode) : undefined
                }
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

      <MobilePillNav
        activeTab={activePrimaryTab}
        hasUnreadFeed={hasUnreadFeed}
        onSelectTab={onSelectPrimaryTab}
      />
    </div>
  );
}
