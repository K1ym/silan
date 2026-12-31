import { lazy, Suspense, useState } from "react";
import type { ConversationTurnsResponse, Space } from "@silan/contracts";
import { Button, FloatingSidePanel, Icon, Tabs } from "@silan/ui/components";
import { ConversationHistoryDrawer } from "./ConversationHistoryDrawer.tsx";

export type SpaceDrawerKind = "history" | "cognition" | "authority" | "automation";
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
  onToast,
}: SpaceGovernanceDrawersProps) {
  const [automationTab, setAutomationTab] = useState<SpaceAutomationTab>("playbooks");
  const effectiveAutomationTab: SpaceAutomationTab =
    !labMode && automationTab === "seams" ? "playbooks" : automationTab;

  const handleOpenChange = (next: boolean) => {
    if (!next) onClose();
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
            <header className="px-4 py-3 border-b border-hairline flex items-center justify-between gap-2 shrink-0">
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
