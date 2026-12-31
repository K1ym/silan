import { useEffect, useMemo, useState } from "react";
import { Streamdown, type CodeHighlighterPlugin } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { StickToBottom } from "use-stick-to-bottom";
import { Icon } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";
import { ApprovalSlip, type ApprovalGrantDecision } from "../ApprovalSlip/ApprovalSlip.tsx";
import { BotAvatar, normalizeSilanBotStatus } from "../BotAvatar/BotAvatar.tsx";
import { HonestReceipt } from "../HonestReceipt/HonestReceipt.tsx";
import { ReasoningTrace } from "../ReasoningTrace/ReasoningTrace.tsx";
import { SourceCitations } from "../SourceCitations/SourceCitations.tsx";
import { ToolTrace } from "../ToolTrace/ToolTrace.tsx";
import type { SilanDockStatus, SilanDockTask, SilanDockTurn } from "./SilanDock.tsx";

const BASE_STREAMDOWN_PLUGINS = { cjk };
let cachedCodePlugin: CodeHighlighterPlugin | null = null;
let pendingCodePlugin: Promise<CodeHighlighterPlugin> | null = null;

function loadCodePlugin(): Promise<CodeHighlighterPlugin> {
  if (cachedCodePlugin) return Promise.resolve(cachedCodePlugin);
  if (!pendingCodePlugin) {
    pendingCodePlugin = import("@streamdown/code").then((m) => {
      cachedCodePlugin = m.code;
      return m.code;
    });
  }
  return pendingCodePlugin;
}

const STATUS_CN: Readonly<Record<SilanDockStatus, string>> = {
  idle: "待命",
  running: "处理中",
  waiting: "等待确认",
  done: "已完成",
  interrupted: "已中断",
  unknown: "状态未知",
};

export interface SilanConversationStreamProps {
  readonly isPage: boolean;
  readonly panelTab: "chat" | "queue";
  readonly turns: readonly SilanDockTurn[];
  readonly tasks: readonly SilanDockTask[];
  readonly status: SilanDockStatus;
  readonly statusSummary?: string;
  readonly shortContextLabel?: string;
  readonly busyAction: boolean;
  readonly copiedTurnId: string | null;
  readonly onCopyTurn: (turnId: string, content: string) => void;
  readonly onDecideApproval?: (id: string, approve: boolean, note?: string) => void;
  readonly onApproveWithGrant?: (
    id: string,
    reason?: string,
    grantDecision?: ApprovalGrantDecision,
  ) => void;
  readonly onApproveAndContinue?: (id: string, note?: string) => void;
  readonly onOpenArtifact?: (artifactId: string) => void;
  readonly onUndoReceipt?: (receiptId: string) => void;
  readonly hasCopyHandler: boolean;
}

export function SilanConversationStream({
  isPage,
  panelTab,
  turns,
  tasks,
  status,
  statusSummary,
  shortContextLabel,
  busyAction,
  copiedTurnId,
  onCopyTurn,
  onDecideApproval,
  onApproveWithGrant,
  onApproveAndContinue,
  onOpenArtifact,
  onUndoReceipt,
  hasCopyHandler,
}: SilanConversationStreamProps) {
  const lastTurn = turns[turns.length - 1];
  const hasStreamingAssistantTail =
    status === "running" && lastTurn?.role === "assistant";
  const liveBotStatus = normalizeSilanBotStatus(status);
  const turnAvatarSize = isPage ? 24 : 20;
  const hasFencedCode = useMemo(
    () => turns.some((t) => t.role === "assistant" && (t.content.includes("```") || t.content.includes("~~~"))),
    [turns],
  );
  const [codePlugin, setCodePlugin] = useState<CodeHighlighterPlugin | null>(() => cachedCodePlugin);

  useEffect(() => {
    if (!hasFencedCode || codePlugin) return;
    let active = true;
    void loadCodePlugin().then((plugin) => {
      if (active) setCodePlugin(plugin);
    });
    return () => {
      active = false;
    };
  }, [codePlugin, hasFencedCode]);

  const streamdownPlugins = useMemo(
    () => (codePlugin ? { cjk, code: codePlugin } : BASE_STREAMDOWN_PLUGINS),
    [codePlugin],
  );

  return (
    <StickToBottom className="flex-1 min-h-0 overflow-y-auto relative" resize="smooth" initial="instant">
      <StickToBottom.Content
        className={
          isPage
            ? "max-w-[740px] mx-auto px-4 sm:px-8 pt-6 pb-8 space-y-6"
            : "p-4 space-y-6"
        }
      >
        {panelTab === "queue" ? (
          tasks.length === 0 ? (
            <div className={isPage ? "py-12 text-center space-y-2" : "py-12 text-center space-y-2"}>
              <div className="text-ui font-medium text-ink-secondary">当前没有进行中的委托</div>
              <p className="text-micro text-ink-muted">交代任务后，进度、执行位置与费用会清晰列在这里。</p>
            </div>
          ) : (
            <div className="space-y-3">
              {tasks.map((task) => (
                <div
                  key={task.id}
                  className="rounded-card bg-recessed p-4 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ui font-medium text-ink truncate">
                      {task.title}
                    </span>
                    <span
                      className={cn(
                        "text-micro px-2 py-1 rounded-pill font-medium shrink-0",
                        task.status === "waiting" && "bg-confirm-surface text-confirm",
                        (task.status === "done" || task.status === "running") &&
                          "bg-accent-soft text-accent-text",
                        (task.status === "interrupted" || task.status === "unknown") &&
                          "bg-danger-surface text-danger",
                      )}
                    >
                      {STATUS_CN[task.status]}
                    </span>
                  </div>
                  {task.detail ? <p className="text-caption text-ink-secondary">{task.detail}</p> : null}
                  {task.staleSourceNotice ? (
                    <div className="text-micro text-confirm bg-confirm-surface rounded-sm px-3 py-2 flex items-center gap-2">
                      <Icon name="alert" size="sm" className="shrink-0" />
                      <span>{task.staleSourceNotice}</span>
                    </div>
                  ) : null}
                  <div className="flex items-center justify-between text-micro text-ink-muted pt-1">
                    <span>执行位置：{task.deviceLabel}</span>
                    <span>费用：{task.costLabel}</span>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : turns.length === 0 ? (
          <div className="py-12 text-center space-y-2">
            <div className="flex justify-center">
              <BotAvatar role="core" size={44} status={liveBotStatus} decorative />
            </div>
            <div className="text-ui font-medium text-ink">Silan 已就绪</div>
            <p className="text-micro text-ink-muted">
              {shortContextLabel ? `正在同步「${shortContextLabel}」` : "随时可以开始"}
            </p>
          </div>
        ) : (
          <>
            {turns.map((turn, idx) => {
              const isLastTurn = idx === turns.length - 1;
              const isTurnStreaming = isLastTurn && status === "running";
              const turnBotStatus =
                isLastTurn && (status === "running" || status === "waiting")
                  ? turn.thinkingStreaming
                    ? "thinking"
                    : liveBotStatus
                  : "idle";
              return (
                <div key={turn.id}>
                  {turn.role === "user" ? (
                    <div className="flex justify-end">
                      <div
                        className={cn(
                          "bg-recessed text-ink rounded-card",
                          isPage
                            ? "max-w-[82%] px-4 py-3 text-body"
                            : "max-w-[86%] px-3 py-2 text-ui",
                        )}
                      >
                        {turn.content}
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start gap-3">
                      <div className="pt-1 shrink-0">
                        <BotAvatar role="core" size={turnAvatarSize} status={turnBotStatus} decorative />
                      </div>
                      <div className="flex-1 min-w-0 space-y-3">
                        {/* 1. prompt-kit ReasoningTrace (auto-opens while thinking, folds on finish) */}
                        {turn.thinking || turn.thinkingStreaming ? (
                          <ReasoningTrace
                            content={turn.thinking ?? ""}
                            isStreaming={Boolean(turn.thinkingStreaming)}
                            durationMs={turn.thinkingDurationMs}
                          />
                        ) : null}

                        {/* 2. prompt-kit ChainOfThought + ToolTrace (real vertical step timeline) */}
                        {turn.toolCalls && turn.toolCalls.length > 0 ? (
                          <ToolTrace steps={turn.toolCalls} />
                        ) : null}

                        {/* 3. Streamdown Editorial Markdown + Lazy Shiki Code Highlighting */}
                        {turn.content ? (
                          <div className={isPage ? "silan-prose-page" : "silan-prose"}>
                            <Streamdown
                              plugins={streamdownPlugins}
                              isAnimating={isTurnStreaming}
                            >
                              {turn.content}
                            </Streamdown>
                          </div>
                        ) : isTurnStreaming && !turn.thinkingStreaming && !(turn.toolCalls && turn.toolCalls.length > 0) ? (
                          <div className="flex items-center gap-2 text-caption text-ink-muted py-1">
                            <span className="flex items-center gap-1 h-4" aria-hidden="true">
                              <span className="silan-wave-bar" />
                              <span className="silan-wave-bar" />
                              <span className="silan-wave-bar" />
                              <span className="silan-wave-bar" />
                            </span>
                            <span className="silan-shimmer">
                              {statusSummary ? `正在处理「${statusSummary}」…` : "正在思考与核对…"}
                            </span>
                          </div>
                        ) : null}

                        {/* 4. prompt-kit SourceCitations (Memory / Wiki / File Provenance Pills) */}
                        {turn.citations && turn.citations.length > 0 ? (
                          <SourceCitations items={turn.citations} />
                        ) : null}

                        {/* 5. ApprovalSlip (Progressive Disclosure Confirmation) */}
                        {turn.approval && (onDecideApproval || onApproveWithGrant) ? (
                          <ApprovalSlip
                            id={turn.approval.id}
                            title={turn.approval.title}
                            summary={turn.approval.summary}
                            scopeText={turn.approval.scopeText}
                            actorLabel={turn.approval.actorLabel}
                            status={turn.approval.status}
                            unifiedDiffs={turn.approval.unifiedDiffs}
                            grantProposal={turn.approval.grantProposal}
                            busy={busyAction}
                            onApprove={(note) => onDecideApproval?.(turn.approval!.id, true, note)}
                            onApproveWithGrant={
                              onApproveWithGrant
                                ? (reason, grantDecision) =>
                                    onApproveWithGrant(turn.approval!.id, reason, grantDecision)
                                : undefined
                            }
                            onApproveAndContinue={
                              onApproveAndContinue
                                ? (note) => onApproveAndContinue(turn.approval!.id, note)
                                : undefined
                            }
                            onReject={(note) => onDecideApproval?.(turn.approval!.id, false, note)}
                          />
                        ) : null}

                        {/* 6. HonestReceipt */}
                        {turn.receipt ? (
                          <HonestReceipt
                            status={turn.receipt.status}
                            headline={turn.receipt.headline}
                            detail={turn.receipt.detail}
                            artifactLabel={turn.receipt.artifactLabel}
                            onOpenArtifact={
                              turn.receipt.artifactId && onOpenArtifact
                                ? () => onOpenArtifact(turn.receipt!.artifactId!)
                                : undefined
                            }
                            onUndo={
                              turn.receipt.undoable && onUndoReceipt
                                ? () => onUndoReceipt(turn.receipt!.id)
                                : undefined
                            }
                          />
                        ) : null}

                        {/* 7. Quiet Action & Provenance Footer */}
                        {!isTurnStreaming && (turn.content || turn.modelLabel || turn.costLabel) ? (
                          <div className="flex items-center gap-2 pt-1 text-micro text-ink-muted">
                            {turn.content && hasCopyHandler ? (
                              <button
                                type="button"
                                onClick={() => onCopyTurn(turn.id, turn.content)}
                                className="inline-flex items-center gap-1 px-2 py-1 -ml-2 rounded-sm hover:bg-surface-hover hover:text-ink transition-colors cursor-pointer"
                              >
                                <Icon name={copiedTurnId === turn.id ? "check" : "copy"} size="sm" />
                                <span>{copiedTurnId === turn.id ? "已复制" : "复制"}</span>
                              </button>
                            ) : null}
                            {turn.modelLabel ? <span>{turn.modelLabel}</span> : null}
                            {turn.costLabel ? <span>· {turn.costLabel}</span> : null}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {status === "running" && !hasStreamingAssistantTail ? (
              <div className="flex items-center gap-3">
                <BotAvatar role="core" size={turnAvatarSize} status={liveBotStatus} decorative />
                <div className="flex items-center gap-2 text-caption text-ink-muted">
                  <span className="flex items-center gap-1 h-4" aria-hidden="true">
                    <span className="silan-wave-bar" />
                    <span className="silan-wave-bar" />
                    <span className="silan-wave-bar" />
                    <span className="silan-wave-bar" />
                  </span>
                  <span className="silan-shimmer">
                    {statusSummary ? `正在处理「${statusSummary}」…` : "正在思考与核对…"}
                  </span>
                </div>
              </div>
            ) : null}
          </>
        )}
      </StickToBottom.Content>
    </StickToBottom>
  );
}
