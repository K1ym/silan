import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { motion } from "motion/react";
import { Button } from "../../components/Button/Button.tsx";
import { Icon } from "../../components/Icon/Icon.tsx";
import { InlineRenameInput } from "../../components/InlineRenameInput/InlineRenameInput.tsx";
import { cn } from "../../lib/cn.ts";
import { BaseDrawer } from "../../primitives/BaseDrawer.tsx";
import type {
  ApprovalGrantDecision,
  ApprovalGrantProposal,
  ApprovalSlipDiff,
} from "../ApprovalSlip/ApprovalSlip.tsx";
import { BotAvatar, normalizeSilanBotStatus } from "../BotAvatar/BotAvatar.tsx";
import type {
  HonestReceiptArtifactChip,
  HonestReceiptMoveSpaceOption,
} from "../HonestReceipt/HonestReceipt.tsx";
import type { SourceCitationItem } from "../SourceCitations/SourceCitations.tsx";
import type { ToolCallStepItem } from "../ToolTrace/ToolTrace.tsx";
import { parseUserTurnMentions } from "./MentionPopover.tsx";
import {
  PAGE_STARTER_PROMPTS,
  SilanConversationStream,
} from "./SilanConversationStream.tsx";
import { SilanFloatingDockBar } from "./SilanFloatingDockBar.tsx";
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
  readonly artifactSpaceName?: string;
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
  readonly isError?: boolean;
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
  readonly moveSpaceOptions?: readonly HonestReceiptMoveSpaceOption[];
  readonly onMoveArtifactSpace?: (
    artifact: HonestReceiptArtifactChip,
    targetSpaceId: string,
  ) => void;
  readonly onUndoReceipt?: (receiptId: string) => void;
  readonly onClearConversation?: () => void;
  readonly onCopyMessage?: (content: string) => void;
  readonly onMobileBack?: () => void;
}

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

function PaneFileDropOverlay() {
  return (
    <div
      aria-label="拖拽文件上传提示"
      className="absolute inset-2 rounded-sheet border border-dashed border-accent bg-accent-soft/75 z-30 pointer-events-none flex flex-col items-center justify-center gap-1.5 text-center px-4"
    >
      <Icon name="files" size="lg" className="text-accent" />
      <div className="text-ui font-medium text-accent-text">松开以添加文件至本次对话</div>
      <div className="text-micro text-ink-secondary">支持文稿、表格、PDF 与图片</div>
    </div>
  );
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
  rightRailOpen,
  onToggleRightRail,
  reserveWindowControlsInset = false,
  onStartNewConversation,
  onRenameConversation,
  onOpenProviderSettings,
  onSaveTurnAsNote,
  onEditUserTurn,
  onRegenerateTurn,
  mentionItems,
  quickPrompts,
  onExpandToFullChat,
  onSubmit,
  onSteer,
  onStop,
  onDecideApproval,
  onApproveWithGrant,
  onApproveAndContinue,
  onOpenArtifact,
  moveSpaceOptions,
  onMoveArtifactSpace,
  onUndoReceipt,
  onClearConversation,
  onCopyMessage,
  onMobileBack,
}: SilanDockProps) {
  const isDesktop = useMediaMinWidth(768);
  const [panelTab, setPanelTab] = useState<"chat" | "queue">("chat");
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);
  const [streamScrolled, setStreamScrolled] = useState(false);
  const [isRenamingTitle, setIsRenamingTitle] = useState(false);
  const [paneDragOver, setPaneDragOver] = useState(false);
  const paneDragDepthRef = useRef(0);

  useEffect(() => {
    if (mode !== "docked" || embedded || isDesktop || typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onModeChange("pill");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [embedded, mode, isDesktop, onModeChange]);

  useEffect(() => {
    if (mode !== "page" || !onRenameConversation || typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "F2" || isRenamingTitle) return;
      const activeEl = document.activeElement as HTMLElement | null;
      const tag = activeEl?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || activeEl?.isContentEditable) return;
      e.preventDefault();
      setIsRenamingTitle(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isRenamingTitle, mode, onRenameConversation]);

  useEffect(() => {
    if (turns.length === 0) setStreamScrolled(false);
  }, [turns.length]);

  const hasReadyAttachments = attachments.some(
    (a) => a.status !== "error" && a.status !== "parsing",
  );

  const handleSend = (mentionPrefix?: string) => {
    const trimmed = draft.trim();
    if (!trimmed && !hasReadyAttachments && !mentionPrefix) return;
    const bodyText =
      trimmed || (hasReadyAttachments ? "请阅读并分析所附文件" : "请阅读所引用的上下文");
    const outbound = mentionPrefix ? `${mentionPrefix}\n${bodyText}` : bodyText;
    if (status === "running" && onSteer) {
      onSteer(outbound);
      return;
    }
    onSubmit(outbound);
  };

  const handleRecallLastUserTurn = useCallback((): boolean => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const candidate = turns[i]!;
      if (candidate.role === "user" && candidate.content.trim()) {
        onDraftChange(parseUserTurnMentions(candidate.content).cleanContent);
        return true;
      }
    }
    return false;
  }, [onDraftChange, turns]);

  const handleCopyTurn = (turnId: string, content: string) => {
    onCopyMessage?.(content);
    setCopiedTurnId(turnId);
    window.setTimeout(() => {
      setCopiedTurnId((cur) => (cur === turnId ? null : cur));
    }, 1500);
  };

  const handlePaneDragEnter = (e: DragEvent<HTMLElement>) => {
    if (!onAttachFiles || !Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
    e.preventDefault();
    paneDragDepthRef.current += 1;
    setPaneDragOver(true);
  };

  const handlePaneDragOver = (e: DragEvent<HTMLElement>) => {
    if (!onAttachFiles || !Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
    e.preventDefault();
  };

  const handlePaneDragLeave = (e: DragEvent<HTMLElement>) => {
    if (!onAttachFiles || !Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
    paneDragDepthRef.current = Math.max(0, paneDragDepthRef.current - 1);
    if (paneDragDepthRef.current === 0) setPaneDragOver(false);
  };

  const handlePaneDrop = (e: DragEvent<HTMLElement>) => {
    if (!onAttachFiles) return;
    paneDragDepthRef.current = 0;
    setPaneDragOver(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      onAttachFiles(files);
    }
  };

  const shortContextLabel = contextLabel ? contextLabel.replace(/^[^·]+·\s*/, "") : undefined;
  const hasDraft = draft.trim().length > 0 || hasReadyAttachments;
  const botStatus = normalizeSilanBotStatus(status);
  const newConversationAction =
    onStartNewConversation ?? (turns.length > 0 ? onClearConversation : undefined);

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
      onOpenProviderSettings={onOpenProviderSettings}
      thinkingEffort={thinkingEffort}
      onThinkingEffortChange={onThinkingEffortChange}
      attachments={attachments}
      onAttachFiles={onAttachFiles}
      onRemoveAttachment={onRemoveAttachment}
      mentionItems={mentionItems}
      onRequestRecallLastUserTurn={handleRecallLastUserTurn}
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
      providerOptions={providerOptions}
      quickPrompts={quickPrompts}
      onSelectQuickPrompt={onDraftChange}
      onScrolledChange={isPage ? setStreamScrolled : undefined}
      onCopyTurn={handleCopyTurn}
      onEditUserTurn={onEditUserTurn}
      onRegenerateTurn={onRegenerateTurn}
      onOpenProviderSettings={
        onOpenProviderSettings ? () => onOpenProviderSettings() : undefined
      }
      onSaveTurnAsNote={onSaveTurnAsNote}
      onDecideApproval={onDecideApproval}
      onApproveWithGrant={onApproveWithGrant}
      onApproveAndContinue={onApproveAndContinue}
      onOpenArtifact={onOpenArtifact}
      moveSpaceOptions={moveSpaceOptions}
      onMoveArtifactSpace={onMoveArtifactSpace}
      onUndoReceipt={onUndoReceipt}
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
    <div
      onDragEnter={handlePaneDragEnter}
      onDragOver={handlePaneDragOver}
      onDragLeave={handlePaneDragLeave}
      onDrop={handlePaneDrop}
      className="relative flex flex-col h-full w-full overflow-hidden"
    >
      {paneDragOver && onAttachFiles ? <PaneFileDropOverlay /> : null}

      <header
        className={cn(
          "px-3 flex items-center justify-between gap-2 shrink-0 rounded-none select-none",
          embedded ? "h-9 min-h-[36px]" : "h-10",
        )}
      >
        {embedded ? (
          <span className="inline-flex items-center gap-2 text-caption font-semibold text-ink min-w-0">
            <BotAvatar role="core" size={18} status={botStatus} decorative />
            <span>思岚</span>
            {status === "running" ? (
              <span className="px-2 py-0.5 rounded-pill bg-accent-soft text-accent-text text-micro font-medium">
                生成中
              </span>
            ) : status === "waiting" ? (
              <span className="px-2 py-0.5 rounded-pill bg-confirm-surface text-confirm text-micro font-medium">
                待确认
              </span>
            ) : null}
          </span>
        ) : (
          renderPanelTabs()
        )}

        <div className="flex items-center gap-0.5 shrink-0">
          {newConversationAction ? (
            embedded ? (
              <Button
                variant="ghost"
                size="iconSm"
                aria-label="新对话"
                title="新对话"
                onClick={newConversationAction}
              >
                <Icon name="plus" size="sm" />
              </Button>
            ) : (
              <Button variant="ghost" size="xs" onClick={newConversationAction}>
                新对话
              </Button>
            )
          ) : null}

          {embedded ? (
            <Button
              variant="ghost"
              size="iconSm"
              aria-label="展开全屏对话"
              title="展开全屏对话"
              onClick={onExpandToFullChat ?? (() => onModeChange("full"))}
            >
              <Icon name="maximize" size="sm" />
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="iconSm"
              aria-label={isFull ? "停靠右侧" : "全屏展开"}
              title={isFull ? "停靠右侧" : "全屏展开"}
              onClick={() => onModeChange(isFull ? "docked" : "full")}
              className="hidden md:inline-flex"
            >
              <Icon name={isFull ? "minimize" : "maximize"} size="sm" />
            </Button>
          )}

          {!embedded ? (
            <Button
              variant="ghost"
              size="iconSm"
              aria-label="收起思岚分屏"
              title="收起"
              onClick={() => onModeChange("pill")}
            >
              <Icon name="chevronDown" size="md" />
            </Button>
          ) : null}
        </div>
      </header>

      {renderStream(false)}

      <div className="px-2.5 pb-2.5 pt-1 shrink-0">
        {renderEditorialComposer(false, embedded || !isFull)}
      </div>
    </div>
  );

  // Dedicated First-Class Silan Chat Surface (Integrated 40px Penetrating Header + Full-Pane Dropzone)
  if (mode === "page") {
    const firstUserTurn = turns.find((t) => t.role === "user");
    const cleanFirstUserTitle = firstUserTurn
      ? parseUserTurnMentions(firstUserTurn.content).cleanContent.trim().slice(0, 36)
      : "";
    const activeTitle = conversationTitle?.trim() || cleanFirstUserTitle || "新对话";

    return (
      <div
        onDragEnter={handlePaneDragEnter}
        onDragOver={handlePaneDragOver}
        onDragLeave={handlePaneDragLeave}
        onDrop={handlePaneDrop}
        className="relative h-full w-full flex flex-col bg-surface overflow-hidden"
      >
        {paneDragOver && onAttachFiles ? <PaneFileDropOverlay /> : null}

        <header
          data-tauri-drag-region
          className={cn(
            "h-10 min-h-[40px] px-4 flex items-center justify-between gap-2 shrink-0 rounded-none select-none transition-colors",
            streamScrolled && "border-b border-hairline",
            reserveWindowControlsInset && "pr-[140px]",
          )}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {onMobileBack ? (
              <button
                type="button"
                aria-label="返回工作区"
                onClick={onMobileBack}
                className="md:hidden size-7 rounded-sm text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
              >
                <Icon name="arrowLeft" size="md" />
              </button>
            ) : null}

            {isRenamingTitle && onRenameConversation ? (
              <div className="w-[220px] max-w-full">
                <InlineRenameInput
                  value={activeTitle}
                  ariaLabel="重命名当前对话"
                  onCommit={(nextTitle) => {
                    setIsRenamingTitle(false);
                    onRenameConversation(nextTitle);
                  }}
                  onCancel={() => setIsRenamingTitle(false)}
                />
              </div>
            ) : onRenameConversation ? (
              <button
                type="button"
                title="点击或按 F2 重命名对话"
                onClick={() => setIsRenamingTitle(true)}
                className="h-7 px-1.5 -ml-1.5 rounded-xs text-ui font-medium text-ink hover:bg-surface-hover inline-flex items-center gap-1.5 truncate max-w-[320px] transition-colors cursor-pointer"
              >
                <span className="truncate">{activeTitle}</span>
              </button>
            ) : (
              <span className="text-ui font-medium text-ink truncate max-w-[320px]">
                {activeTitle}
              </span>
            )}

            {pageHeaderSpaceLabel ? (
              <span className="text-micro text-ink-muted truncate max-w-[184px]">
                {pageHeaderSpaceLabel}
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {pageHeaderExtra}

            {newConversationAction ? (
              <Button
                variant="ghost"
                size="xs"
                aria-label="新对话"
                title="新对话"
                onClick={newConversationAction}
              >
                <Icon name="plus" size="sm" />
                <span>新对话</span>
              </Button>
            ) : null}

            {onToggleRightRail ? (
              <Button
                variant="ghost"
                size="iconSm"
                active={Boolean(rightRailOpen)}
                aria-label={rightRailOpen ? "收起右侧边栏" : "展开右侧边栏"}
                title={rightRailOpen ? "收起右侧边栏" : "展开右侧边栏"}
                onClick={onToggleRightRail}
              >
                <Icon name="panelRight" size="md" />
              </Button>
            ) : null}
          </div>
        </header>

        {turns.length === 0 && !activeApproval && status !== "running" ? (
          <div className="flex-1 min-h-0 flex flex-col items-center justify-center px-6 pb-8 overflow-y-auto">
            <div className="w-full max-w-[660px] flex flex-col items-center">
              <BotAvatar role="core" size={40} status={botStatus} decorative />
              <h1 className="mt-4 font-editorial text-display font-normal tracking-tight text-ink text-center">
                Silan，暂且这么叫你。
              </h1>
              <div className="mt-6 w-full">{renderEditorialComposer(true)}</div>
              {(() => {
                const pageStarters =
                  quickPrompts && quickPrompts.length > 0 ? quickPrompts : PAGE_STARTER_PROMPTS;
                return pageStarters.length > 0 ? (
                  <div
                    className="mt-3 flex flex-wrap items-center justify-center gap-2"
                    aria-label="快捷开场提示"
                  >
                    {pageStarters.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => onDraftChange(prompt)}
                        className="h-7 px-3 rounded-sm border border-hairline bg-surface hover:bg-surface-hover hover:border-subtle text-micro text-ink-secondary hover:text-ink inline-flex items-center transition-colors cursor-pointer select-none"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                ) : null;
              })()}
            </div>
          </div>
        ) : (
          <>
            {renderStream(true)}

            <div className="shrink-0 px-5 pt-2 pb-[max(16px,env(safe-area-inset-bottom))] sm:pb-5">
              <div className="max-w-[700px] mx-auto">{renderEditorialComposer(true)}</div>
            </div>
          </>
        )}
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

  return (
    <SilanFloatingDockBar
      isDesktop={isDesktop}
      hideMobileBar={hideMobileBar}
      isShrunk={mode === "pill"}
      status={status}
      statusSummary={statusSummary}
      botStatus={botStatus}
      draft={draft}
      onDraftChange={onDraftChange}
      placeholder={placeholder}
      hasDraft={hasDraft}
      busyAction={busyAction}
      activeApproval={activeApproval}
      latestReceipt={latestReceipt}
      onModeChange={onModeChange}
      onSend={() => handleSend()}
      onStop={onStop}
      onDecideApproval={onDecideApproval}
      onApproveWithGrant={onApproveWithGrant}
      onApproveAndContinue={onApproveAndContinue}
      onOpenArtifact={onOpenArtifact}
      onUndoReceipt={onUndoReceipt}
      composerSlot={renderEditorialComposer(false)}
    />
  );
}
