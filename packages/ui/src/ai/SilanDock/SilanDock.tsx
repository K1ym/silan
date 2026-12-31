import { useEffect, useState, type ReactNode } from "react";
import { Glass, KonstaProvider } from "konsta/react";
import { AnimatePresence, motion } from "motion/react";
import { Button } from "../../components/Button/Button.tsx";
import { Icon } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";
import { useIsDarkTheme } from "../../lib/useIsDarkTheme.ts";
import { BaseDrawer } from "../../primitives/BaseDrawer.tsx";
import {
  ApprovalSlip,
  type ApprovalGrantDecision,
  type ApprovalGrantProposal,
  type ApprovalSlipDiff,
} from "../ApprovalSlip/ApprovalSlip.tsx";
import { BotAvatar, normalizeSilanBotStatus } from "../BotAvatar/BotAvatar.tsx";
import type { SourceCitationItem } from "../SourceCitations/SourceCitations.tsx";
import type { ToolCallStepItem } from "../ToolTrace/ToolTrace.tsx";
import { SilanConversationStream } from "./SilanConversationStream.tsx";

export type SilanDockMode = "pill" | "sheet" | "docked" | "full" | "page";
export type SilanDockStatus = "idle" | "running" | "waiting" | "done" | "interrupted" | "unknown";
export type SilanLiveStatus = SilanDockStatus;
export type SilanThinkingEffort = "off" | "low" | "medium" | "high";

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

export interface SilanDockReceipt {
  readonly id: string;
  readonly status: "done" | "interrupted" | "unknown";
  readonly headline: string;
  readonly detail: string;
  readonly artifactId?: string;
  readonly artifactLabel?: string;
  readonly undoable?: boolean;
}

export interface SilanDockTurn {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly thinking?: string;
  readonly thinkingStreaming?: boolean;
  readonly thinkingDurationMs?: number;
  readonly toolCalls?: readonly ToolCallStepItem[];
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
  readonly staleSourceNotice?: string;
}

export interface SilanDockProps {
  readonly mode: SilanDockMode;
  readonly onModeChange: (mode: SilanDockMode) => void;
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
  readonly thinkingEffort?: SilanThinkingEffort;
  readonly onThinkingEffortChange?: (next: SilanThinkingEffort) => void;
  readonly placeholder?: string;
  readonly busyAction?: boolean;
  readonly hideMobileBar?: boolean;
  readonly pageHeaderExtra?: ReactNode;
  readonly pageHeaderSpaceLabel?: string;
  readonly onSubmit: (prompt: string) => void;
  readonly onSteer?: (instruction: string) => void;
  readonly onStop?: () => void;
  readonly onDecideApproval?: (id: string, approve: boolean, note?: string) => void;
  readonly onApproveWithGrant?: (
    id: string,
    reason?: string,
    grantDecision?: ApprovalGrantDecision,
  ) => void;
  readonly onApproveAndContinue?: (id: string, note?: string) => void;
  readonly onOpenArtifact?: (artifactId: string) => void;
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

const EFFORT_CYCLE: readonly SilanThinkingEffort[] = ["low", "medium", "high"];
const EFFORT_LABEL: Readonly<Record<SilanThinkingEffort, string>> = {
  off: "快答",
  low: "轻思考",
  medium: "思考",
  high: "深思考",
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
  thinkingEffort,
  onThinkingEffortChange,
  placeholder = "直接告诉 Silan…",
  busyAction = false,
  hideMobileBar = false,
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
  const isDesktopLg = useMediaMinWidth(1024);
  const isDark = useIsDarkTheme();
  const [panelTab, setPanelTab] = useState<"chat" | "queue">("chat");
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== "docked" || isDesktopLg || typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onModeChange("pill");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, isDesktopLg, onModeChange]);

  const handleSend = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    if (status === "running" && onSteer) {
      onSteer(trimmed);
      return;
    }
    onSubmit(trimmed);
  };

  const handleCopyTurn = (turnId: string, content: string) => {
    onCopyMessage?.(content);
    setCopiedTurnId(turnId);
    window.setTimeout(() => {
      setCopiedTurnId((cur) => (cur === turnId ? null : cur));
    }, 1600);
  };

  const shortContextLabel = contextLabel ? contextLabel.replace(/^[^·]+·\s*/, "") : undefined;
  const hasDraft = draft.trim().length > 0;
  const botStatus = normalizeSilanBotStatus(status);

  const renderEditorialComposer = (isPage: boolean) => (
    <div
      className={cn(
        "bg-surface rounded-card shadow-[var(--shadow-card)] transition-shadow focus-within:shadow-[var(--shadow-card-hover)]",
        isPage ? "p-4 space-y-3" : "p-3 space-y-2",
      )}
    >
      <textarea
        value={draft}
        onChange={(e) => onDraftChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            handleSend();
          }
        }}
        rows={isPage ? 2 : 1}
        placeholder={
          status === "running"
            ? "运行中可随时插话更正…"
            : isPage
              ? "和 Silan 聊聊，或把一件事交给我…"
              : placeholder
        }
        className={cn(
          "w-full bg-transparent text-ink placeholder:text-ink-muted outline-none resize-none field-sizing-content",
          isPage ? "text-body max-h-40 min-h-[28px]" : "text-ui max-h-28",
        )}
      />

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {shortContextLabel ? (
            <button
              type="button"
              onClick={onToggleContext}
              className={cn(
                "inline-flex items-center gap-1 h-7 px-3 rounded-pill text-micro transition-colors cursor-pointer max-w-[184px]",
                contextAttached
                  ? "bg-recessed text-ink-secondary hover:text-ink"
                  : "text-ink-muted hover:bg-surface-hover hover:text-ink-secondary",
              )}
            >
              <Icon name="fileText" size="sm" className="shrink-0 opacity-75" />
              <span className="truncate">{shortContextLabel}</span>
              {contextAttached ? <Icon name="x" size="sm" className="shrink-0 opacity-65" /> : null}
            </button>
          ) : null}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {thinkingEffort && onThinkingEffortChange ? (
            <button
              type="button"
              onClick={() => {
                const idx = EFFORT_CYCLE.indexOf(thinkingEffort);
                const next = EFFORT_CYCLE[(idx + 1) % EFFORT_CYCLE.length] ?? "medium";
                onThinkingEffortChange(next);
              }}
              title="切换思考深度"
              className={cn(
                "inline-flex items-center gap-1 h-7 px-2 rounded-pill text-micro transition-colors cursor-pointer",
                thinkingEffort === "high"
                  ? "bg-accent-soft text-accent-text font-medium"
                  : "text-ink-muted hover:bg-surface-hover hover:text-ink-secondary",
              )}
            >
              <Icon name="sparkles" size="sm" className="shrink-0" />
              <span>{EFFORT_LABEL[thinkingEffort]}</span>
            </button>
          ) : null}
          {modelLabel ? (
            <span
              className={cn(
                "text-micro text-ink-muted truncate max-w-[136px]",
                isPage && "hidden sm:inline",
              )}
            >
              {modelLabel}
            </span>
          ) : null}
          {status === "running" && onStop ? (
            <button
              type="button"
              aria-label="停止任务"
              onClick={onStop}
              className="h-8 w-8 rounded-pill bg-solid text-solid-fg hover:bg-solid-hover inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
            >
              <Icon name="stop" size="sm" />
            </button>
          ) : null}
          {status !== "running" || !onStop || (onSteer && hasDraft) ? (
            <button
              type="button"
              aria-label={status === "running" ? "发送更正" : "发送给 Silan"}
              disabled={!hasDraft}
              onClick={handleSend}
              className={cn(
                "h-8 w-8 rounded-pill inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:cursor-default",
                hasDraft
                  ? "bg-accent text-accent-fg hover:bg-accent-hover"
                  : "bg-recessed text-ink-muted",
              )}
            >
              <Icon name="arrowUp" size="md" strokeWidth={2} />
            </button>
          ) : null}
        </div>
      </div>
    </div>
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
      {/* Whisper-Clean Borderless Top Strip */}
      <header className="h-12 px-4 flex items-center justify-between gap-2 shrink-0 select-none">
        {renderPanelTabs()}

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
            aria-label="收回到下方灵动岛"
            title="收起"
            onClick={() => onModeChange("pill")}
          >
            <Icon name="chevronDown" size="md" />
          </Button>
        </div>
      </header>

      {/* Scrollable Streamdown + StickToBottom Conversation / Queue */}
      {renderStream(false)}

      {/* Sculpted Editorial Composer Inside Floating Panel */}
      <div className="px-4 pb-4 pt-1 shrink-0">
        {renderEditorialComposer(false)}
      </div>
    </div>
  );

  // Dedicated First-Class Silan Chat Surface (Claude / ChatGPT Editorial Rhythm on Desktop & Mobile!)
  if (mode === "page") {
    const isEmptyChat = panelTab === "chat" && turns.length === 0;
    return (
      <div className="h-full w-full flex flex-col bg-surface md:bg-studio overflow-hidden">
        <div className="flex-1 min-h-0 px-0 md:p-3 flex">
          <div className="flex-1 min-h-0 flex flex-col rounded-none md:rounded-card bg-surface md:shadow-[var(--shadow-paper)] overflow-hidden">
            {/* Borderless Whisper-Clean Top Strip (Strict 4/8pt Alignment) */}
            <header className="shrink-0">
              <div className="max-w-[740px] mx-auto px-4 sm:px-8 h-14 md:h-12 flex items-center justify-between gap-2 select-none">
                <div className="flex items-center gap-2 min-w-0">
                  {onMobileBack ? (
                    <button
                      type="button"
                      aria-label="返回工作区"
                      onClick={onMobileBack}
                      className="md:hidden size-10 rounded-pill bg-recessed text-ink hover:bg-surface-hover inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                    >
                      <Icon name="arrowLeft" size="md" />
                    </button>
                  ) : null}
                  {renderPanelTabs()}
                  {pageHeaderSpaceLabel ? (
                    <span className="hidden md:inline text-micro text-ink-muted truncate max-w-[184px]">
                      · {pageHeaderSpaceLabel}
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {pageHeaderExtra}
                  {onClearConversation && turns.length > 0 ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      aria-label="新对话"
                      title="新对话"
                      onClick={onClearConversation}
                      className="whitespace-nowrap"
                    >
                      <Icon name="plus" size="sm" />
                      <span className="hidden sm:inline">新对话</span>
                    </Button>
                  ) : null}
                </div>
              </div>
            </header>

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
                    <p className="text-caption text-ink-muted">
                      去触碰你本该拥有的一切。
                    </p>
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

  // Desktop Detached Floating Right Companion Panel (>=1024px) OR Responsive Overlay Sheet (<1024px Tablet/Mobile)
  if (mode === "docked") {
    if (!isDesktopLg) {
      return (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-overlay p-0 md:p-3"
          onClick={(e) => {
            if (e.target === e.currentTarget) onModeChange("pill");
          }}
        >
          <motion.aside
            aria-label="Silan 对话与工作队列"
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
        aria-label="Silan 对话与工作队列"
        initial={{ opacity: 0, x: 20, scale: 0.985 }}
        animate={{ opacity: 1, x: 0, scale: 1 }}
        exit={{ opacity: 0, x: 20, scale: 0.985 }}
        transition={{ type: "spring", stiffness: 360, damping: 34, mass: 0.85 }}
        className="flex shrink-0 self-stretch w-[368px] my-3 mr-3 rounded-card bg-surface overflow-hidden"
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
  // + Mobile Non-Floating Docked Bottom Footer Bar (ZERO floating occlusion on phones!)
  const isShrunk = mode === "pill";
  const hasApproval = Boolean(activeApproval && activeApproval.status === "pending");
  const hasReceipt = Boolean(latestReceipt && !hasApproval);
  const hasStackPanel = !isShrunk && (hasApproval || hasReceipt || status === "running");

  if (!isDesktop) {
    if (hideMobileBar) return null;
    return (
      <KonstaProvider theme="ios" dark={isDark}>
        <footer
          aria-label="移动端 Silan 底栏"
          className="pointer-events-none absolute inset-x-0 bottom-0 w-full silan-mobile-dock-fade px-4 pt-4 pb-[max(16px,env(safe-area-inset-bottom))] z-20"
        >
          {/* Real Konsta UI v5.6 iOS 26 Liquid Glass Single Studio Pill */}
          <div className="pointer-events-auto w-full max-w-[540px] mx-auto">
            <Glass className="min-h-[52px] rounded-pill pl-3 pr-2 flex items-center gap-2 focus-within:ring-1 focus-within:ring-accent">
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
            </Glass>
          </div>
        </footer>
      </KonstaProvider>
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
            : "silan-glass-overlay w-[min(520px,calc(100%-24px))]",
          !isShrunk && (hasStackPanel ? "rounded-card" : "rounded-pill"),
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
                {status === "idle" ? "Silan" : statusSummary ?? STATUS_CN[status]}
              </span>
              {status === "idle" ? (
                <span className="ml-1 px-2 h-5 inline-flex items-center rounded-pill bg-island-surface text-micro font-medium text-island-muted tracking-tight">
                  ⌘J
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
                onClick={() => onOpenArtifact(latestReceipt.artifactId!)}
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
                      ? (note) => onApproveAndContinue(activeApproval.id, note)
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
                        onClick={() => onOpenArtifact(latestReceipt.artifactId!)}
                        className="text-micro text-accent hover:underline cursor-pointer"
                      >
                        {latestReceipt.artifactLabel ?? "打开原稿"}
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

            <div className="h-12 pl-3 pr-2 flex items-center gap-2">
              <BotAvatar role="core" size={22} status={botStatus} decorative />

              {contextLabel && contextAttached ? (
                <span className="inline-flex items-center gap-1 h-6 px-2 rounded-pill bg-promptbar-surface text-promptbar-muted text-micro font-medium max-w-[136px] shrink-0">
                  <span className="truncate">{contextLabel.replace(/^[^·]+·\s*/, "")}</span>
                  <button
                    type="button"
                    aria-label="取消附着当前上下文"
                    onClick={onToggleContext}
                    className="text-promptbar-muted hover:text-promptbar-ink cursor-pointer"
                  >
                    <Icon name="x" size="sm" />
                  </button>
                </span>
              ) : null}

              <input
                type="text"
                value={draft}
                onChange={(e) => onDraftChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    handleSend();
                  } else if (e.key === "Escape") {
                    onModeChange("pill");
                  }
                }}
                placeholder={status === "running" ? "运行中可随时插话更正…" : placeholder}
                className="flex-1 min-w-0 bg-transparent text-ui text-promptbar-ink placeholder:text-promptbar-muted outline-none py-1"
              />

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  aria-label="缩小为灵动岛"
                  title="缩小为灵动岛"
                  onClick={() => onModeChange("pill")}
                  className="size-8 rounded-pill inline-flex items-center justify-center text-promptbar-muted hover:text-promptbar-ink hover:bg-promptbar-surface-hover transition-colors cursor-pointer"
                >
                  <Icon name="minimize" size="sm" />
                </button>
                <button
                  type="button"
                  aria-label="右侧对话"
                  title="停靠右侧悬浮对话"
                  onClick={() => onModeChange("docked")}
                  className="size-8 rounded-pill inline-flex items-center justify-center text-promptbar-muted hover:text-promptbar-ink hover:bg-promptbar-surface-hover transition-colors cursor-pointer"
                >
                  <Icon name="panelRight" size="sm" />
                </button>
                <button
                  type="button"
                  aria-label={status === "running" ? "发送更正" : "发送给 Silan"}
                  onClick={handleSend}
                  className={cn(
                    "size-8 rounded-pill inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer",
                    hasDraft || status === "running"
                      ? "bg-accent text-accent-fg hover:bg-accent-hover"
                      : "bg-promptbar-surface text-promptbar-muted hover:bg-accent hover:text-accent-fg",
                  )}
                >
                  <Icon name="arrowUp" size="md" strokeWidth={2} />
                </button>
              </div>
            </div>
          </motion.div>
        )}
        </AnimatePresence>
      </motion.section>
    </div>
  );
}
