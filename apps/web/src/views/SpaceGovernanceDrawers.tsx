import { lazy, Suspense, useEffect, useState } from "react";
import type { ConversationTurnsResponse, Space } from "@silan/contracts";
import { Badge, Button, EmptyState, FloatingSidePanel, Icon, Tabs } from "@silan/ui/components";
import { ConversationHistoryDrawer } from "./ConversationHistoryDrawer.tsx";
import { isTauriDesktopRuntime } from "./DesktopWindowControls.tsx";

export type SpaceDrawerKind = "details" | "history" | "cognition" | "authority" | "automation";
export type SpaceAutomationTab = "playbooks" | "seams" | "proactive";

const LazySpaceCognitionDrawer = lazy(() =>
  import("./SpaceCognitionDrawer.tsx").then((m) => ({ default: m.SpaceCognitionDrawer })),
);

const LazySpaceAuthorityDrawer = lazy(() =>
  import("./SpaceAuthorityDrawer.tsx").then((m) => ({ default: m.SpaceAuthorityDrawer })),
);

const LazyPlaybooksRecipesPanel = lazy(() =>
  import("./PlaybooksRecipesPanel.tsx").then((m) => ({ default: m.PlaybooksRecipesPanel })),
);

const LazySeamsEvolutionPanel = lazy(() =>
  import("./SeamsEvolutionPanel.tsx").then((m) => ({ default: m.SeamsEvolutionPanel })),
);

const LazyProactivePlansPanel = lazy(() =>
  import("./ProactivePlansPanel.tsx").then((m) => ({ default: m.ProactivePlansPanel })),
);

export interface SpaceGovernanceDrawersProps {
  readonly activeDrawer: SpaceDrawerKind | null;
  readonly onClose: () => void;
  readonly onSelectDrawer?: (drawer: SpaceDrawerKind) => void;
  readonly space: Space | null;
  readonly labMode?: boolean;
  readonly activeConversationId: string | null;
  readonly onSelectConversation: (
    conversationId: string,
    turnsSnapshot?: ConversationTurnsResponse,
  ) => void;
  readonly onStartNewConversation: () => void;
  readonly onDeletedConversation?: (conversationId: string) => void;
  readonly onResumeRecovery?: (input: {
    readonly conversationId: string;
    readonly batchId: string;
    readonly suspendedFiberId: string;
  }) => void;
  readonly onOpenNoteId?: (noteId: string) => void;
  readonly onApplyDelegationPrompt?: (prompt: string) => void;
  readonly onSpaceUpdated?: (updatedSpace: Space) => void;
  readonly onSpaceImported?: (importedSpace: Space) => void;
  readonly onForgetSpace?: (spaceId: string) => Promise<void>;
  readonly onToast?: (message: string) => void;
}

function DrawerLoadingFallback({
  title,
  onClose,
}: {
  readonly title: string;
  readonly onClose: () => void;
}) {
  return (
    <FloatingSidePanel
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      width="lg"
    >
      <div className="h-full flex items-center justify-center gap-2 text-caption text-ink-muted p-6">
        <Icon name="loader" size="sm" className="animate-spin" />
        <span>正在载入空间面板…</span>
      </div>
    </FloatingSidePanel>
  );
}

function PanelLoadingFallback() {
  return (
    <div className="py-12 flex items-center justify-center gap-2 text-caption text-ink-muted">
      <Icon name="loader" size="sm" className="animate-spin" />
      <span>正在载入工作台…</span>
    </div>
  );
}

export function SpaceGovernanceDrawers({
  activeDrawer,
  onClose,
  onSelectDrawer,
  space,
  labMode = false,
  activeConversationId,
  onSelectConversation,
  onStartNewConversation,
  onDeletedConversation,
  onResumeRecovery,
  onOpenNoteId,
  onApplyDelegationPrompt,
  onSpaceUpdated,
  onSpaceImported,
  onForgetSpace,
  onToast,
}: SpaceGovernanceDrawersProps) {
  const [automationTab, setAutomationTab] = useState<SpaceAutomationTab>("playbooks");
  const [confirmForget, setConfirmForget] = useState(false);
  const [forgetting, setForgetting] = useState(false);

  useEffect(() => {
    setConfirmForget(false);
  }, [activeDrawer, space?.id]);

  const effectiveAutomationTab: SpaceAutomationTab =
    !labMode && automationTab === "seams" ? "playbooks" : automationTab;

  const handleOpenChange = (next: boolean) => {
    if (!next) onClose();
  };

  const handleConfirmForget = async () => {
    if (!space || !onForgetSpace) return;
    setForgetting(true);
    try {
      await onForgetSpace(space.id);
      setConfirmForget(false);
      onClose();
    } catch (err) {
      onToast?.(`彻底遗忘空间失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setForgetting(false);
    }
  };

  const automationDrawerTitle = labMode ? "流程、演化与自动化" : "常用流程与计划";
  const automationTabs = labMode
    ? [
        { value: "playbooks", label: "常用流程与配方" },
        { value: "seams", label: "SEAMS 演化" },
        { value: "proactive", label: "提醒与联邦" },
      ]
    : [
        { value: "playbooks", label: "常用流程与配方" },
        { value: "proactive", label: "主动提醒与计划" },
      ];

  return (
    <>
      <FloatingSidePanel
        open={activeDrawer === "details"}
        onOpenChange={handleOpenChange}
        title={space ? `${space.name} · 空间详情` : "空间详情"}
        width="lg"
      >
        {activeDrawer === "details" ? (
          <div className="h-full flex flex-col min-h-0">
            <header
              className={`px-4 py-3 border-b border-hairline flex items-center justify-between gap-2 shrink-0 ${
                isTauriDesktopRuntime() ? "md:pr-[140px]" : ""
              }`}
            >
              <h2 className="text-heading font-semibold text-ink truncate">空间详情</h2>
              <Button
                variant="ghost"
                size="icon"
                aria-label="关闭空间详情"
                onClick={onClose}
              >
                <Icon name="x" size="sm" />
              </Button>
            </header>

            <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-5">
              {!space ? (
                <EmptyState compact icon="folder" title="当前未选中空间" />
              ) : (
                <>
                  <section className="rounded-control border border-hairline bg-recessed divide-y divide-hairline">
                    <div className="px-4 py-3 space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-ui font-semibold text-ink">{space.name}</span>
                        {space.spaceKind === "shared" ? (
                          <Badge tone="accent" size="xs">共享</Badge>
                        ) : null}
                      </div>
                      {space.description ? (
                        <p className="text-caption text-ink-secondary">{space.description}</p>
                      ) : null}
                    </div>
                    <div className="px-4 py-2.5 flex items-center justify-between text-caption text-ink-secondary">
                      <span>类型</span>
                      <span className="text-ink font-medium">
                        {space.spaceKind === "shared" ? "共享空间" : "空间"}
                      </span>
                    </div>
                    <div className="px-4 py-2.5 flex items-center justify-between text-caption text-ink-secondary">
                      <span>关联本地文件夹</span>
                      <span className="text-ink font-medium tabular-nums">
                        {space.mountedFolders?.length ?? 0} 个
                      </span>
                    </div>
                  </section>

                  {onSelectDrawer ? (
                    <section aria-label="空间治理入口" className="space-y-2">
                      <div className="text-micro font-medium text-ink-muted">空间管理</div>
                      <div className="rounded-control border border-hairline bg-surface divide-y divide-hairline">
                        {(
                          [
                            {
                              id: "cognition" as const,
                              icon: "brain" as const,
                              label: "空间摘要与复盘",
                              desc: "查看活态摘要、待解张力与表达偏好",
                            },
                            {
                              id: "authority" as const,
                              icon: "shield" as const,
                              label: "空间权限与边界",
                              desc: "操作权限记录、持续托付、仅本地围栏与归档",
                            },
                            {
                              id: "automation" as const,
                              icon: "sliders" as const,
                              label: "常用流程与计划",
                              desc: "空间常用流程、配方与主动提醒计划",
                            },
                          ]
                        ).map((entry) => (
                          <button
                            key={entry.id}
                            type="button"
                            onClick={() => onSelectDrawer(entry.id)}
                            className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-surface-hover transition-colors cursor-pointer"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <Icon name={entry.icon} size="sm" className="text-ink-secondary shrink-0" />
                              <div className="min-w-0">
                                <div className="text-caption font-medium text-ink">{entry.label}</div>
                                <div className="text-micro text-ink-muted truncate">{entry.desc}</div>
                              </div>
                            </div>
                            <Icon name="chevronRight" size="sm" className="text-ink-muted shrink-0" />
                          </button>
                        ))}
                      </div>
                    </section>
                  ) : null}

                  {onForgetSpace ? (
                    <section
                      aria-label="彻底遗忘当前空间"
                      className="rounded-control border border-hairline bg-recessed px-4 py-3.5 space-y-2.5"
                    >
                      <div>
                        <div className="text-caption font-semibold text-danger">
                          彻底遗忘当前空间
                        </div>
                        <p className="text-micro text-ink-muted mt-0.5">
                          销毁「{space.name}」的加密密钥并清除关联记忆，不可恢复。关联的本地文件夹原文件不会被删除。
                        </p>
                      </div>
                      {!confirmForget ? (
                        <Button variant="danger" size="xs" onClick={() => setConfirmForget(true)}>
                          <Icon name="trash" size="sm" />
                          彻底遗忘
                        </Button>
                      ) : (
                        <div className="flex items-center gap-2">
                          <Button
                            variant="danger"
                            size="xs"
                            disabled={forgetting}
                            onClick={() => void handleConfirmForget()}
                          >
                            {forgetting ? "销毁中…" : "确认彻底销毁"}
                          </Button>
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={forgetting}
                            onClick={() => setConfirmForget(false)}
                          >
                            取消
                          </Button>
                        </div>
                      )}
                    </section>
                  ) : null}
                </>
              )}
            </div>
          </div>
        ) : null}
      </FloatingSidePanel>

      <ConversationHistoryDrawer
        open={activeDrawer === "history"}
        onOpenChange={handleOpenChange}
        spaceId={space?.id ?? null}
        spaceName={space?.name}
        activeConversationId={activeConversationId}
        onSelectConversation={onSelectConversation}
        onStartNewConversation={onStartNewConversation}
        onDeletedConversation={onDeletedConversation}
        onResumeRecovery={onResumeRecovery}
        onToast={onToast}
      />

      {activeDrawer === "cognition" ? (
        <Suspense fallback={<DrawerLoadingFallback title="空间摘要与复盘" onClose={onClose} />}>
          <LazySpaceCognitionDrawer
            open
            onOpenChange={handleOpenChange}
            spaceId={space?.id ?? null}
            spaceName={space?.name}
            labMode={labMode}
            hasMountedFolders={(space?.mountedFolders?.length ?? 0) > 0}
            onOpenNoteId={(noteId) => {
              onClose();
              onOpenNoteId?.(noteId);
            }}
            onApplyDelegationPrompt={(prompt) => {
              onClose();
              onApplyDelegationPrompt?.(prompt);
            }}
            onToast={onToast}
          />
        </Suspense>
      ) : null}

      {activeDrawer === "authority" ? (
        <Suspense fallback={<DrawerLoadingFallback title="空间权限与边界" onClose={onClose} />}>
          <LazySpaceAuthorityDrawer
            open
            onOpenChange={handleOpenChange}
            space={space}
            onSpaceUpdated={onSpaceUpdated}
            onForgetSpace={onForgetSpace}
            onToast={onToast}
          />
        </Suspense>
      ) : null}

      <FloatingSidePanel
        open={activeDrawer === "automation"}
        onOpenChange={handleOpenChange}
        title={space ? `${space.name} · ${automationDrawerTitle}` : automationDrawerTitle}
        width="lg"
      >
        {activeDrawer === "automation" ? (
          <div className="h-full flex flex-col min-h-0">
            <header
              className={`px-4 py-3 border-b border-hairline flex items-center justify-between gap-2 shrink-0 ${
                isTauriDesktopRuntime() ? "md:pr-[140px]" : ""
              }`}
            >
              <h2 className="text-heading font-semibold text-ink truncate">{automationDrawerTitle}</h2>
              <Button
                variant="ghost"
                size="icon"
                aria-label="关闭流程与计划抽屉"
                onClick={onClose}
              >
                <Icon name="x" size="sm" />
              </Button>
            </header>

            <div className="px-4 pt-2 shrink-0 overflow-x-auto">
              <Tabs
                variant="underline"
                size="sm"
                className="shrink-0 whitespace-nowrap"
                ariaLabel="流程与计划分组"
                value={effectiveAutomationTab}
                onValueChange={(next) => setAutomationTab(next as SpaceAutomationTab)}
                items={automationTabs}
              />
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
              <Suspense fallback={<PanelLoadingFallback />}>
                {effectiveAutomationTab === "playbooks" ? (
                  <LazyPlaybooksRecipesPanel
                    space={space}
                    labMode={labMode}
                    onToast={onToast}
                    onSpaceImported={onSpaceImported}
                  />
                ) : effectiveAutomationTab === "seams" && labMode ? (
                  <LazySeamsEvolutionPanel space={space} labMode={labMode} onToast={onToast} />
                ) : (
                  <LazyProactivePlansPanel space={space} labMode={labMode} onToast={onToast} />
                )}
              </Suspense>
            </div>
          </div>
        ) : null}
      </FloatingSidePanel>
    </>
  );
}
