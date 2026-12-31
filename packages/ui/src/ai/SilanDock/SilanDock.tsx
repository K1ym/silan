import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Button } from "../../components/Button/Button.tsx";
import { Icon } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";
import { BaseDrawer } from "../../primitives/BaseDrawer.tsx";
import {
  ApprovalSlip,
  type ApprovalGrantDecision,
  type ApprovalGrantProposal,
  type ApprovalSlipDiff,
} from "../ApprovalSlip/ApprovalSlip.tsx";
import { BotAvatar, normalizeSilanBotStatus } from "../BotAvatar/BotAvatar.tsx";
import type { HonestReceiptArtifactChip } from "../HonestReceipt/HonestReceipt.tsx";
import type { SourceCitationItem } from "../SourceCitations/SourceCitations.tsx";
import type { ToolCallStepItem } from "../ToolTrace/ToolTrace.tsx";
import { SilanConversationStream } from "./SilanConversationStream.tsx";
import { SilanPromptComposer } from "./SilanPromptComposer.tsx";

export type SilanDockMode = "pill" | "sheet" | "docked" | "full" | "page";
export type SilanDockStatus = "idle" | "running" | "waiting" | "done" | "interrupted" | "unknown";
export type SilanLiveStatus = SilanDockStatus;
export type SilanThinkingEffort = "off" | "low" | "medium" | "high";

export interface SilanPromptModelOption {
  readonly id: string;
  readonly label: string;
  readonly reasoning?: boolean;
}

export interface SilanPromptProviderOption {
  readonly id: string;
  readonly label: string;
  readonly configured?: boolean;
  readonly isCustomGateway?: boolean;
  readonly models: readonly SilanPromptModelOption[];
}

export interface SilanDockAttachment {
  readonly id: string;
  readonly filename: string;
  readonly kind: "image" | "pdf" | "table" | "text";
  readonly status?: "parsing" | "ready" | "error";
  readonly summary?: string;
  readonly previewText?: string;
}

export interface SilanMentionItem {
  readonly id: string;
  readonly kind: "note" | "canvas" | "file" | "bot";
  readonly label: string;
  readonly subtitle?: string;
  readonly insertText?: string;
}

export interface SilanSubAgentItem {
  readonly id: string;
  readonly runId?: string;
  readonly agentName: string;
  readonly role?: string;
  readonly roleLabel?: string;
  readonly objective: string;
  readonly status: "running" | "done" | "error";
  readonly summary?: string;
  readonly durationMs?: number;
}

export interface SilanDockApproval {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly scopeText: string;
  readonly actorLabel?: string;
  readonly status: "pending" | "approved" | "rejected" | "unknown";
  readonly unifiedDiffs?: readonly ApprovalSlipDiff[];
  readonly grantProposal?: ApprovalGrantProposal;
}

export type SilanDockReceiptArtifact = HonestReceiptArtifactChip;

export interface SilanDockReceipt {
  readonly id: string;
  readonly status: "done" | "interrupted" | "unknown";
  readonly headline: string;
  readonly detail: string;
  readonly artifactId?: string;
  readonly artifactKind?: "note" | "canvas" | "bot";
  readonly artifactSpaceId?: string;
  readonly artifactLabel?: string;
  readonly artifacts?: readonly SilanDockReceiptArtifact[];
  readonly undoable?: boolean;
}

export interface SilanDockTurn {
  readonly id: string;
  /** Stable client-side React render key that never mutates when server turnId arrives. */
  readonly renderKey?: string;
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly attachmentNames?: readonly string[];
  readonly thinking?: string;
  readonly thinkingStreaming?: boolean;
  readonly thinkingDurationMs?: number;
  readonly toolCalls?: readonly ToolCallStepItem[];
  readonly subAgents?: readonly SilanSubAgentItem[];
  readonly citations?: readonly SourceCitationItem[];
  readonly modelLabel?: string;
  readonly costLabel?: string;
  readonly memoryCitations?: readonly string[];
  readonly receipt?: SilanDockReceipt;
  readonly approval?: SilanDockApproval;
  readonly isLocalFallback?: boolean;
}

export interface SilanDockTask {
  readonly id: string;
  readonly title: string;
  readonly status: SilanDockStatus;
  readonly deviceLabel: string;
  readonly costLabel: string;
  readonly detail?: string;
  readonly elapsedLabel?: string;
  readonly staleSourceNotice?: string;
}

export interface SilanDockProps {
  readonly mode: SilanDockMode;
  readonly onModeChange: (mode: SilanDockMode) => void;
  /** When true, renders docked chat cleanly inside UnifiedRightSidebar without a second outer aside wrapper. */
  readonly embedded?: boolean;
  readonly status: SilanDockStatus;
  readonly statusSummary?: string;
  readonly contextLabel?: string;
  readonly contextAttached: boolean;
  readonly onToggleContext: () => void;
  readonly draft: string;
  readonly onDraftChange: (value: string) => void;
  readonly turns: readonly SilanDockTurn[];
  readonly tasks: readonly SilanDockTask[];
  readonly activeApproval?: SilanDockApproval | null;
  readonly latestReceipt?: SilanDockReceipt | null;
  readonly modelLabel?: string;
  readonly providerOptions?: readonly SilanPromptProviderOption[];
  readonly selectedProviderId?: string;
  readonly onSelectProvider?: (providerId: string) => void;
  readonly selectedModelId?: string;
  readonly onSelectModel?: (modelId: string) => void;
  readonly thinkingEffort?: SilanThinkingEffort;
  readonly onThinkingEffortChange?: (next: SilanThinkingEffort) => void;
  readonly attachments?: readonly SilanDockAttachment[];
  readonly onAttachFiles?: (files: readonly File[]) => void;
  readonly onRemoveAttachment?: (attachmentId: string) => void;
  readonly placeholder?: string;
  readonly busyAction?: boolean;
  readonly hideMobileBar?: boolean;
  readonly conversationTitle?: string;
  readonly pageHeaderExtra?: ReactNode;
  readonly pageHeaderSpaceLabel?: string;
  readonly rightRailOpen?: boolean;
  readonly onToggleRightRail?: () => void;
  readonly reserveWindowControlsInset?: boolean;
  readonly onStartNewConversation?: () => void;
  readonly onRenameConversation?: (nextTitle: string) => void;
  readonly onOpenProviderSettings?: (providerId?: string) => void;
  readonly onSaveTurnAsNote?: (content: string, turnId: string) => void;
  readonly onEditUserTurn?: (turnId: string, nextContent: string) => void;
  readonly onRegenerateTurn?: (
    turnId: string,
    overrideProviderId?: string,
    overrideModelId?: string,
  ) => void;
  readonly mentionItems?: readonly SilanMentionItem[];
  readonly quickPrompts?: readonly string[];
  readonly onExpandToFullChat?: () => void;
  readonly onSubmit: (prompt: string) => void;
  readonly onSteer?: (instruction: string) => void;
  readonly onStop?: () => void;
  readonly onDecideApproval?: (id: string, approve: boolean, note?: string) => void;
  readonly onApproveWithGrant?: (
    id: string,
    reason?: string,
    grantDecision?: ApprovalGrantDecision,
  ) => void;
  readonly onApproveAndContinue?: (
    id: string,
    note?: string,
    grantDecision?: ApprovalGrantDecision,
  ) => void;
  readonly onOpenArtifact?: (
    artifactId: string,
    kind?: "note" | "canvas" | "bot",
    spaceId?: string,
  ) => void;
  readonly onUndoReceipt?: (receiptId: string) => void;
  readonly onClearConversation?: () => void;
  readonly onCopyMessage?: (content: string) => void;
  readonly onMobileBack?: () => void;
}

const STATUS_CN: Readonly<Record<SilanDockStatus, string>> = {
  idle: "待命",
  running: "处理中",
  waiting: "等待确认",
  done: "已完成",
  interrupted: "已中断",
  unknown: "状态未知",
};

function useMediaMinWidth(minWidthPx: number): boolean {
  const query = `(min-width: ${minWidthPx}px)`;
  const [matches, setMatches] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}

export function SilanDock({
  mode,
  onModeChange,
  embedded = false,
  status,
  statusSummary,
  contextLabel,
  contextAttached,
  onToggleContext,
  draft,
  onDraftChange,
  turns,
  tasks,
  activeApproval,
  latestReceipt,
  modelLabel,
  providerOptions,
  selectedProviderId,
  onSelectProvider,
  selectedModelId,
  onSelectModel,
  thinkingEffort,
  onThinkingEffortChange,
  attachments = [],
  onAttachFiles,
  onRemoveAttachment,
  placeholder = "直接告诉思岚…",
  busyAction = false,
  hideMobileBar = false,
  conversationTitle,
  pageHeaderExtra,
  pageHeaderSpaceLabel,
  onSubmit,
  onSteer,
  onStop,
  onDecideApproval,
  onApproveWithGrant,
  onApproveAndContinue,
  onOpenArtifact,
  onUndoReceipt,
  onClearConversation,
  onCopyMessage,
  onMobileBack,
}: SilanDockProps) {
  const isDesktop = useMediaMinWidth(768);
  const [panelTab, setPanelTab] = useState<"chat" | "queue">("chat");
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== "docked" || embedded || isDesktop || typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onModeChange("pill");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [embedded, mode, isDesktop, onModeChange]);

  const hasReadyAttachments = attachments.some((a) => a.status !== "error" && a.status !== "parsing");

  const handleSend = () => {
    const trimmed = draft.trim();
    if (!trimmed && !hasReadyAttachments) return;
    const outbound = trimmed || "请阅读并分析所附文件";
    if (status === "running" && onSteer) {
      onSteer(outbound);
      return;
    }
    onSubmit(outbound);
  };

  const handleCopyTurn = (turnId: string, content: string) => {
    onCopyMessage?.(content);
    setCopiedTurnId(turnId);
    window.setTimeout(() => {
      setCopiedTurnId((cur) => (cur === turnId ? null : cur));
    }, 1600);
  };

  const shortContextLabel = contextLabel ? contextLabel.replace(/^[^·]+·\s*/, "") : undefined;
  const hasDraft = draft.trim().length > 0 || hasReadyAttachments;
  const botStatus = normalizeSilanBotStatus(status);

  const renderEditorialComposer = (isPage: boolean, isCompact = false) => (
    <SilanPromptComposer
      isPage={isPage}
      compact={isCompact}
      draft={draft}
      onDraftChange={onDraftChange}
      status={status}
      placeholder={placeholder}
      shortContextLabel={shortContextLabel}
      contextAttached={contextAttached}
      onToggleContext={onToggleContext}
      modelLabel={modelLabel}
      providerOptions={providerOptions}
      selectedProviderId={selectedProviderId}
      onSelectProvider={onSelectProvider}
      selectedModelId={selectedModelId}
      onSelectModel={onSelectModel}
      thinkingEffort={thinkingEffort}
      onThinkingEffortChange={onThinkingEffortChange}
      attachments={attachments}
      onAttachFiles={onAttachFiles}
      onRemoveAttachment={onRemoveAttachment}
      onSend={handleSend}
      onStop={onStop}
      canSteer={Boolean(onSteer)}
    />
  );

  const renderStream = (isPage: boolean) => (
    <SilanConversationStream
      isPage={isPage}
      panelTab={panelTab}
      turns={turns}
      tasks={tasks}
      status={status}
      statusSummary={statusSummary}
      shortContextLabel={shortContextLabel}
      busyAction={busyAction}
      copiedTurnId={copiedTurnId}
      onCopyTurn={handleCopyTurn}
      onDecideApproval={onDecideApproval}
      onApproveWithGrant={onApproveWithGrant}
      onApproveAndContinue={onApproveAndContinue}
      onOpenArtifact={onOpenArtifact}
      onUndoReceipt={onUndoReceipt}
      hasCopyHandler={Boolean(onCopyMessage)}
    />
  );

  const renderPanelTabs = () => (
    <div className="inline-flex items-center gap-1 p-1 rounded-pill bg-recessed text-caption shrink-0 whitespace-nowrap">
      <button
        type="button"
        onClick={() => setPanelTab("chat")}
        className={cn(
          "px-3 h-7 rounded-pill cursor-pointer transition-colors inline-flex items-center gap-1 whitespace-nowrap shrink-0",
          panelTab === "chat"
            ? "bg-surface-elevated text-ink font-medium shadow-[var(--shadow-card)]"
            : "text-ink-secondary hover:text-ink",
        )}
      >
        <span>对话</span>
      </button>
      <button
        type="button"
        onClick={() => setPanelTab("queue")}
        className={cn(
          "px-3 h-7 rounded-pill cursor-pointer transition-colors inline-flex items-center gap-1 whitespace-nowrap shrink-0",
          panelTab === "queue"
            ? "bg-surface-elevated text-ink font-medium shadow-[var(--shadow-card)]"
            : "text-ink-secondary hover:text-ink",
        )}
      >
        <span>工作队列</span>
        {tasks.length > 0 ? (
          <span className="text-micro text-ink-muted tabular-nums">{tasks.length}</span>
        ) : null}
      </button>
    </div>
  );

  const renderPanelContent = (isFull: boolean) => (
    <div className="flex flex-col h-full w-full overflow-hidden">
      <header className="h-10 px-3 flex items-center justify-between gap-2 shrink-0 select-none">
        {embedded ? (
          <span className="inline-flex items-center gap-2 text-caption font-semibold text-ink">
            <BotAvatar role="core" size={18} status={botStatus} decorative />
            <span>思岚</span>
          </span>
        ) : (
          renderPanelTabs()
        )}

        <div className="flex items-center gap-1 shrink-0">
          {onClearConversation && turns.length > 0 ? (
            <Button variant="ghost" size="xs" onClick={onClearConversation}>
              新对话
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="icon"
            aria-label={isFull ? "停靠右侧" : "全屏展开"}
            title={isFull ? "停靠右侧" : "全屏展开"}
            onClick={() => onModeChange(isFull ? "docked" : "full")}
            className="hidden md:inline-flex"
          >
            <Icon name={isFull ? "minimize" : "maximize"} size="sm" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="收起思岚分屏"
            title="收起"
            onClick={() => onModeChange("pill")}
          >
            <Icon name="chevronDown" size="md" />
          </Button>
        </div>
      </header>

      {renderStream(false)}

      <div className="px-2.5 pb-2.5 pt-1 shrink-0">
        {renderEditorialComposer(false, embedded || !isFull)}
      </div>
    </div>
  );

  // Dedicated First-Class Silan Chat Surface (Clean Non-Overlapping h-11 Top Header!)
  if (mode === "page") {
    const isEmptyChat = panelTab === "chat" && turns.length === 0;
    const hasLegacyHeaderExtras = Boolean(pageHeaderSpaceLabel || pageHeaderExtra);
    const firstUserTurn = turns.find((t) => t.role === "user");
    const derivedTitle =
      conversationTitle?.trim() ||
      (firstUserTurn ? firstUserTurn.content.trim().slice(0, 36) : "");
    const showTopHeader = Boolean(
      turns.length > 0 || onMobileBack || hasLegacyHeaderExtras || derivedTitle,
    );

    return (
      <div className="h-full w-full flex flex-col bg-surface md:bg-studio overflow-hidden">
        <div className="flex-1 min-h-0 px-0 md:p-3 flex">
          <div className="flex-1 min-h-0 flex flex-col rounded-none md:rounded-card bg-surface md:shadow-[var(--shadow-paper)] overflow-hidden relative">
            {showTopHeader ? (
              <header className="h-11 min-h-[44px] shrink-0 pl-4 pr-4 sm:pl-6 md:pr-14 border-b border-hairline flex items-center justify-between gap-3 select-none">
                <div className="flex items-center gap-2 min-w-0">
                  {onMobileBack ? (
                    <button
                      type="button"
                      aria-label="返回工作区"
                      onClick={onMobileBack}
                      className="md:hidden w-8 h-8 min-w-[32px] min-h-[32px] rounded-control bg-recessed text-ink hover:bg-surface-hover inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                    >
                      <Icon name="arrowLeft" size="md" />
                    </button>
                  ) : null}
                  {derivedTitle ? (
                    <span className="text-ui font-medium text-ink truncate">
                      {derivedTitle}
                    </span>
                  ) : null}
                  {pageHeaderSpaceLabel ? (
                    <span className="text-micro text-ink-muted truncate max-w-[184px]">
                      {pageHeaderSpaceLabel}
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {pageHeaderExtra}
                  {onClearConversation && turns.length > 0 ? (
                    <Button
                      variant="secondary"
                      size="xs"
                      aria-label="新对话"
                      title="新对话"
                      onClick={onClearConversation}
                      className="whitespace-nowrap"
                    >
                      <Icon name="plus" size="sm" />
                      <span>新对话</span>
                    </Button>
                  ) : null}
                </div>
              </header>
            ) : null}

            {isEmptyChat ? (
              <div className="flex-1 min-h-0 flex flex-col justify-center px-4 sm:px-8 pb-12">
                <div className="w-full max-w-[680px] mx-auto space-y-6">
                  <div className="text-center space-y-2">
                    <div className="flex justify-center pb-1">
                      <BotAvatar role="core" size={56} status={botStatus} decorative />
                    </div>
                    <h1 className="font-editorial text-display font-semibold text-ink tracking-tight">
                      Silan，暂且这么叫你。
                    </h1>
                  </div>
                  {renderEditorialComposer(true)}
                </div>
              </div>
            ) : (
              <>
                {renderStream(true)}
                <div className="shrink-0 px-4 sm:px-8 pt-2 pb-[max(16px,env(safe-area-inset-bottom))] sm:pb-6">
                  <div className="max-w-[740px] mx-auto">
                    {renderEditorialComposer(true)}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Docked Mode (Embedded in UnifiedRightSidebar OR Standalone Companion Panel)
  if (mode === "docked") {
    if (embedded) {
      return (
        <section
          aria-label="思岚"
          className="h-full w-full flex flex-col overflow-hidden bg-surface"
        >
          {renderPanelContent(false)}
        </section>
      );
    }
    if (!isDesktop) {
      return (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-overlay p-0 md:p-3"
          onClick={(e) => {
            if (e.target === e.currentTarget) onModeChange("pill");
          }}
        >
          <motion.aside
            aria-label="思岚与工作队列"
            initial={{ opacity: 0, x: 24, scale: 0.985 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: 24, scale: 0.985 }}
            transition={{ type: "spring", stiffness: 360, damping: 34, mass: 0.85 }}
            className="w-full md:w-[min(400px,calc(100%-24px))] h-full rounded-none md:rounded-card bg-surface overflow-hidden flex flex-col pb-[env(safe-area-inset-bottom)] md:pb-0"
            style={{ boxShadow: "var(--shadow-popover)" }}
          >
            {renderPanelContent(false)}
          </motion.aside>
        </div>
      );
    }
    return (
      <motion.aside
        aria-label="思岚与工作队列"
        initial={{ opacity: 0, x: 20, scale: 0.985 }}
        animate={{ opacity: 1, x: 0, scale: 1 }}
        exit={{ opacity: 0, x: 20, scale: 0.985 }}
        transition={{ type: "spring", stiffness: 360, damping: 34, mass: 0.85 }}
        className="flex shrink-0 self-stretch w-[300px] xl:w-[360px] my-3 mr-3 rounded-card bg-surface overflow-hidden"
        style={{ boxShadow: "var(--shadow-paper)" }}
      >
        {renderPanelContent(false)}
      </motion.aside>
    );
  }

  // Full-Screen Mode (Desktop Modal Overlay OR Mobile Native Drawer)
  if (mode === "full") {
    if (!isDesktop) {
      return (
        <BaseDrawer
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) onModeChange("pill");
          }}
          side="bottom"
          title="Silan 对话与工作队列"
          popupClassName="w-full h-full max-h-full rounded-none bg-surface flex flex-col overflow-hidden outline-none pb-[env(safe-area-inset-bottom)]"
        >
          {renderPanelContent(true)}
        </BaseDrawer>
      );
    }
    return (
      <div className="fixed inset-0 z-40 flex items-center justify-center p-6 bg-overlay">
        <motion.section
          aria-label="Silan 完整对话与工作队列"
          initial={{ opacity: 0, y: 12, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ type: "spring", stiffness: 380, damping: 32 }}
          className="w-full max-w-[820px] h-[86%] rounded-card bg-surface overflow-hidden flex flex-col"
          style={{ boxShadow: "var(--shadow-popover)" }}
        >
          {renderPanelContent(true)}
        </motion.section>
      </div>
    );
  }

  // Desktop Floating Bottom Liquid-Glass PromptBar <-> Dynamically Shrunk Island
  // + Mobile Non-Floating Docked Bottom Footer Bar
  const isShrunk = mode === "pill";
  const hasApproval = Boolean(activeApproval && activeApproval.status === "pending");
  const hasReceipt = Boolean(latestReceipt && !hasApproval);
  const hasStackPanel = !isShrunk && (hasApproval || hasReceipt || status === "running");

  if (!isDesktop) {
    if (hideMobileBar) return null;
    return (
      <footer
        aria-label="移动端 Silan 底栏"
        className="pointer-events-none absolute inset-x-0 bottom-0 w-full silan-mobile-dock-fade px-4 pt-4 pb-[max(16px,env(safe-area-inset-bottom))] z-20"
      >
        <div className="pointer-events-auto w-full max-w-[540px] mx-auto">
          <div
            className="min-h-[48px] rounded-pill bg-surface pl-3 pr-2 flex items-center gap-2 focus-within:ring-1 focus-within:ring-accent"
            style={{ boxShadow: "var(--shadow-island-dock)" }}
          >
            <BotAvatar role="core" size={22} status={botStatus} decorative />
            <input
              type="text"
              value={draft}
              onChange={(e) => onDraftChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder={status === "running" ? "运行中可随时更正…" : placeholder}
              className="flex-1 min-w-0 bg-transparent text-body text-ink placeholder:text-ink-muted outline-none py-2"
            />

            {hasApproval && activeApproval ? (
              <button
                type="button"
                aria-label={`查看待确认：${activeApproval.title}`}
                onClick={() => onModeChange("full")}
                className="h-8 px-3 rounded-pill bg-confirm-surface text-confirm text-micro font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <span className="h-2 w-2 rounded-pill bg-confirm-dot shrink-0" />
                <span>待确认</span>
              </button>
            ) : status === "running" && onStop ? (
              <button
                type="button"
                aria-label="停止任务"
                onClick={onStop}
                className="h-8 px-3 rounded-pill bg-recessed text-ink text-micro font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <span className="flex items-center gap-1 h-3" aria-hidden="true">
                  <span className="silan-wave-bar" />
                  <span className="silan-wave-bar" />
                  <span className="silan-wave-bar" />
                </span>
                <span>停止</span>
              </button>
            ) : (
              <button
                type="button"
                aria-label="展开完整对话"
                onClick={() => onModeChange("full")}
                className="size-9 rounded-pill text-ink-secondary hover:text-ink inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
              >
                <Icon name="message" size="md" />
              </button>
            )}

            <button
              type="button"
              aria-label={status === "running" ? "发送更正" : "发送给 Silan"}
              disabled={!hasDraft && status !== "running"}
              onClick={handleSend}
              className={cn(
                "size-9 rounded-pill inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:cursor-default",
                hasDraft || status === "running"
                  ? "bg-accent text-accent-fg"
                  : "bg-recessed text-ink-muted",
              )}
            >
              <Icon name="arrowUp" size="md" strokeWidth={2} />
            </button>
          </div>
        </div>
      </footer>
    );
  }

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-6 z-30 flex justify-center px-4">
      <motion.section
        layout
        transition={{ type: "spring", stiffness: 420, damping: 32, mass: 0.8 }}
        aria-label="Silan 底部入口"
        className={cn(
          "pointer-events-auto overflow-hidden",
          isShrunk
            ? "silan-glass-dock rounded-pill w-fit max-w-[360px]"
            : "silan-glass-overlay w-[min(580px,calc(100%-24px))] rounded-card",
        )}
      >
        <AnimatePresence mode="popLayout" initial={false}>
          {isShrunk ? (
            <motion.div
              key="island-compact"
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.16 }}
              className="h-10 pl-2 pr-3 flex items-center gap-2 select-none"
            >
              <button
                type="button"
                onClick={() => onModeChange("sheet")}
                className="flex items-center gap-2 min-w-0 text-left cursor-pointer group"
                aria-label="展开 Silan 输入栏"
              >
                <BotAvatar role="core" size={22} status={botStatus} decorative />
                {status === "running" ? (
                  <span className="flex items-center gap-1 h-4 shrink-0" aria-hidden="true">
                    <span className="silan-wave-bar" />
                    <span className="silan-wave-bar" />
                    <span className="silan-wave-bar" />
                    <span className="silan-wave-bar" />
                  </span>
                ) : status === "waiting" ? (
                  <span className="h-2 w-2 rounded-pill bg-island-confirm shrink-0" />
                ) : status === "done" ? (
                  <Icon name="checkCircle" size="sm" className="text-island-accent shrink-0" />
                ) : status === "interrupted" ? (
                  <Icon name="alert" size="sm" className="text-island-danger shrink-0" />
                ) : null}
                <span className="text-caption font-medium text-island-ink truncate max-w-[184px]">
                  {status === "idle" ? "思岚" : statusSummary ?? STATUS_CN[status]}
                </span>
                {status === "idle" ? (
                  <span className="ml-1 px-2 h-5 inline-flex items-center rounded-pill bg-island-surface text-micro font-medium text-island-muted tracking-tight">
                    {typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform ?? "")
                      ? "⌘J"
                      : "Ctrl+J"}
                  </span>
                ) : null}
              </button>

              {status === "running" && onStop ? (
                <button
                  type="button"
                  onClick={onStop}
                  className="h-6 px-3 rounded-pill bg-island-surface hover:bg-island-surface-hover text-micro font-medium text-island-ink transition-colors cursor-pointer shrink-0"
                >
                  停止
                </button>
              ) : null}

              {status === "waiting" ? (
                <button
                  type="button"
                  onClick={() => onModeChange("sheet")}
                  className="h-6 px-3 rounded-pill bg-accent hover:bg-accent-hover text-accent-fg text-micro font-medium transition-colors cursor-pointer shrink-0"
                >
                  查看
                </button>
              ) : null}

              {status === "done" && latestReceipt?.artifactId && onOpenArtifact ? (
                <button
                  type="button"
                  onClick={() =>
                    onOpenArtifact(
                      latestReceipt.artifactId!,
                      latestReceipt.artifactKind,
                      latestReceipt.artifactSpaceId,
                    )
                  }
                  className="h-6 px-3 rounded-pill bg-island-surface hover:bg-island-surface-hover text-micro font-medium text-island-ink transition-colors cursor-pointer shrink-0"
                >
                  打开
                </button>
              ) : null}
            </motion.div>
          ) : (
            <motion.div
              key="island-promptbar"
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.98 }}
              transition={{ duration: 0.16 }}
              className={cn(hasStackPanel ? "divide-y divide-hairline" : "")}
            >
              {status === "running" ? (
                <div className="px-4 py-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="flex items-center gap-1 h-4 shrink-0" aria-hidden="true">
                      <span className="silan-wave-bar" />
                      <span className="silan-wave-bar" />
                      <span className="silan-wave-bar" />
                      <span className="silan-wave-bar" />
                    </span>
                    <span className="text-caption font-medium text-promptbar-ink truncate">
                      {statusSummary ?? "正在处理当前工作…"}
                    </span>
                  </div>
                  {onStop ? (
                    <Button variant="secondary" size="xs" onClick={onStop}>
                      停止
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {hasApproval && activeApproval && (onDecideApproval || onApproveWithGrant) ? (
                <div className="p-3">
                  <ApprovalSlip
                    id={activeApproval.id}
                    title={activeApproval.title}
                    summary={activeApproval.summary}
                    scopeText={activeApproval.scopeText}
                    actorLabel={activeApproval.actorLabel}
                    status={activeApproval.status}
                    unifiedDiffs={activeApproval.unifiedDiffs}
                    grantProposal={activeApproval.grantProposal}
                    busy={busyAction}
                    onApprove={(note) => onDecideApproval?.(activeApproval.id, true, note)}
                    onApproveWithGrant={
                      onApproveWithGrant
                        ? (reason, grantDecision) =>
                            onApproveWithGrant(activeApproval.id, reason, grantDecision)
                        : undefined
                    }
                    onApproveAndContinue={
                      onApproveAndContinue
                        ? (note, grantDecision) =>
                            onApproveAndContinue(activeApproval.id, note, grantDecision)
                        : undefined
                    }
                    onReject={(note) => onDecideApproval?.(activeApproval.id, false, note)}
                  />
                </div>
              ) : null}

              {hasReceipt && latestReceipt ? (
                <div className="px-4 py-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-caption font-semibold text-ink">{latestReceipt.headline}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      {latestReceipt.artifactId && onOpenArtifact ? (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenArtifact(
                              latestReceipt.artifactId!,
                              latestReceipt.artifactKind,
                              latestReceipt.artifactSpaceId,
                            )
                          }
                          className="text-micro text-accent hover:underline cursor-pointer"
                        >
                          {latestReceipt.artifactLabel ?? "打开"}
                        </button>
                      ) : null}
                      {latestReceipt.undoable && onUndoReceipt ? (
                        <button
                          type="button"
                          onClick={() => onUndoReceipt(latestReceipt.id)}
                          className="text-micro text-ink-muted hover:text-ink cursor-pointer"
                        >
                          撤回
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <p className="text-caption text-ink-secondary">{latestReceipt.detail}</p>
                </div>
              ) : null}

              <div className="p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2 px-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <BotAvatar role="core" size={20} status={botStatus} decorative />
                    <span className="text-micro font-medium text-promptbar-muted">思岚</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      aria-label="缩小为灵动岛"
                      title="缩小为灵动岛"
                      onClick={() => onModeChange("pill")}
                      className="size-7 rounded-pill inline-flex items-center justify-center text-promptbar-muted hover:text-promptbar-ink hover:bg-promptbar-surface-hover transition-colors cursor-pointer"
                    >
                      <Icon name="minimize" size="sm" />
                    </button>
                    <button
                      type="button"
                      aria-label="右侧对话"
                      title="停靠到右侧思岚分屏"
                      onClick={() => onModeChange("docked")}
                      className="size-7 rounded-pill inline-flex items-center justify-center text-promptbar-muted hover:text-promptbar-ink hover:bg-promptbar-surface-hover transition-colors cursor-pointer"
                    >
                      <Icon name="panelRight" size="sm" />
                    </button>
                  </div>
                </div>
                {renderEditorialComposer(false)}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.section>
    </div>
  );
}
