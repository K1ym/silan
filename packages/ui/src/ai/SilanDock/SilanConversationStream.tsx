import { useEffect, useMemo, useState } from "react";
import { Streamdown, type CodeHighlighterPlugin } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { StickToBottom, useStickToBottomContext } from "use-stick-to-bottom";
import { Icon } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";
import { ApprovalSlip, type ApprovalGrantDecision } from "../ApprovalSlip/ApprovalSlip.tsx";
import { BotAvatar, normalizeSilanBotStatus } from "../BotAvatar/BotAvatar.tsx";
import {
  HonestReceipt,
  type HonestReceiptArtifactChip,
} from "../HonestReceipt/HonestReceipt.tsx";
import { ReasoningTrace } from "../ReasoningTrace/ReasoningTrace.tsx";
import { SourceCitations } from "../SourceCitations/SourceCitations.tsx";
import { ToolTrace } from "../ToolTrace/ToolTrace.tsx";
import {
  MENTION_KIND_META,
  parseUserTurnMentions,
  rebuildUserTurnWithMentions,
} from "./MentionPopover.tsx";
import type {
  SilanDockStatus,
  SilanDockTask,
  SilanDockTurn,
  SilanPromptProviderOption,
} from "./SilanDock.tsx";
import {
  AssistantTurnActionToolbar,
  SubAgentCollaborationRow,
  UserTurnActionToolbar,
  UserTurnInlineEditor,
} from "./TurnActionToolbar.tsx";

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

const PAGE_STARTER_PROMPTS: readonly string[] = [
  "帮我整理一份企划提纲",
  "把零散想法梳理成清晰笔记",
  "拆解接下来的行动清单",
];

const DOCKED_STARTER_PROMPTS: readonly string[] = [
  "梳理当前重点",
  "提炼下一步行动",
  "检查遗漏与风险",
];

function TaskGroupCard({ task }: { readonly task: SilanDockTask }) {
  return (
    <div className="rounded-card bg-recessed p-3.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-ui font-medium text-ink truncate">{task.title}</span>
        <span
          className={cn(
            "text-micro px-2 py-0.5 rounded-pill font-medium shrink-0",
            task.status === "waiting" && "bg-confirm-surface text-confirm",
            task.status === "running" && "bg-accent-soft text-accent-text",
            task.status === "done" && "bg-success-surface text-success",
            (task.status === "interrupted" || task.status === "unknown") &&
              "bg-danger-surface text-danger",
          )}
        >
          {task.elapsedLabel && task.status === "running"
            ? `${STATUS_CN[task.status]} · ${task.elapsedLabel}`
            : STATUS_CN[task.status]}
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
  );
}

function StreamScrollCapsule({
  hasTurns,
  status,
  onScrolledChange,
}: {
  readonly hasTurns: boolean;
  readonly status: SilanDockStatus;
  readonly onScrolledChange?: (scrolled: boolean) => void;
}) {
  const { isAtBottom, scrollToBottom, scrollRef } = useStickToBottomContext();

  useEffect(() => {
    if (!onScrolledChange) return;
    const el = scrollRef.current;
    if (!el) return;
    const syncScrollState = () => {
      onScrolledChange(el.scrollTop > 8);
    };
    syncScrollState();
    el.addEventListener("scroll", syncScrollState, { passive: true });
    return () => el.removeEventListener("scroll", syncScrollState);
  }, [onScrolledChange, scrollRef]);

  if (isAtBottom || !hasTurns) return null;

  return (
    <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 pointer-events-none">
      <button
        type="button"
        onClick={() => {
          void scrollToBottom();
        }}
        style={{ boxShadow: "var(--shadow-popover)" }}
        className="pointer-events-auto h-7 px-3 rounded-pill bg-surface hover:bg-surface-hover text-caption font-medium text-ink inline-flex items-center gap-1.5 cursor-pointer transition-colors select-none whitespace-nowrap"
      >
        {status === "running" ? (
          <>
            <span className="size-1.5 rounded-pill bg-accent animate-pulse shrink-0" />
            <span>生成中 · 回到底部</span>
          </>
        ) : (
          <>
            <Icon name="arrowDown" size="sm" className="text-ink-secondary shrink-0" />
            <span>回到底部</span>
          </>
        )}
      </button>
    </div>
  );
}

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
  readonly providerOptions?: readonly SilanPromptProviderOption[];
  readonly quickPrompts?: readonly string[];
  readonly onSelectQuickPrompt?: (prompt: string) => void;
  readonly onScrolledChange?: (scrolled: boolean) => void;
  readonly onCopyTurn: (turnId: string, content: string) => void;
  readonly onEditUserTurn?: (turnId: string, nextContent: string) => void;
  readonly onRegenerateTurn?: (
    turnId: string,
    overrideProviderId?: string,
    overrideModelId?: string,
  ) => void;
  readonly onOpenProviderSettings?: () => void;
  readonly onSaveTurnAsNote?: (content: string, turnId: string) => void;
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
  providerOptions,
  quickPrompts,
  onSelectQuickPrompt,
  onScrolledChange,
  onCopyTurn,
  onEditUserTurn,
  onRegenerateTurn,
  onOpenProviderSettings,
  onSaveTurnAsNote,
  onDecideApproval,
  onApproveWithGrant,
  onApproveAndContinue,
  onOpenArtifact,
  onUndoReceipt,
}: SilanConversationStreamProps) {
  const [editingTurnId, setEditingTurnId] = useState<string | null>(null);

  const lastTurn = turns[turns.length - 1];
  const hasStreamingAssistantTail = status === "running" && lastTurn?.role === "assistant";
  const hasActiveToolMutation =
    status === "running" &&
    Boolean(
      lastTurn?.toolCalls?.some((tc) => tc.status === "running") ||
        lastTurn?.subAgents?.some((sa) => sa.status === "running"),
    );
  const liveBotStatus = normalizeSilanBotStatus(status);

  const latestCompletedAssistantIndex = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const candidate = turns[i]!;
      const isStreamingCandidate = i === turns.length - 1 && status === "running";
      if (candidate.role === "assistant" && !isStreamingCandidate) return i;
    }
    return -1;
  }, [status, turns]);

  const hasFencedCode = useMemo(
    () =>
      turns.some(
        (t) => t.role === "assistant" && (t.content.includes("```") || t.content.includes("~~~")),
      ),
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

  const runningTasks = useMemo(() => tasks.filter((t) => t.status === "running"), [tasks]);
  const waitingTasks = useMemo(() => tasks.filter((t) => t.status === "waiting"), [tasks]);
  const recentTasks = useMemo(
    () => tasks.filter((t) => t.status !== "running" && t.status !== "waiting"),
    [tasks],
  );

  const resolvedStarters =
    quickPrompts && quickPrompts.length > 0
      ? quickPrompts
      : isPage
        ? PAGE_STARTER_PROMPTS
        : DOCKED_STARTER_PROMPTS;

  return (
    <StickToBottom
      className="flex-1 min-h-0 relative overflow-hidden"
      resize={hasActiveToolMutation ? "instant" : "smooth"}
      initial="instant"
    >
      <StickToBottom.Content
        className={
          isPage
            ? "max-w-[700px] mx-auto px-5 py-6 space-y-6"
            : "px-3.5 py-3 space-y-4"
        }
      >
        {panelTab === "queue" ? (
          tasks.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <div className="text-ui font-medium text-ink-secondary">思岚当前处于待命状态</div>
              <p className="text-micro text-ink-muted">
                正在执行的委托、待确认事项与近期完成结果会呈现在这里。
              </p>
            </div>
          ) : (
            <div className="space-y-5" aria-label="思岚正在做什么">
              <div className="text-caption font-semibold text-ink">思岚正在做什么</div>

              {runningTasks.length > 0 ? (
                <section className="space-y-2.5" aria-label="正在执行">
                  <div className="text-micro font-semibold text-ink-muted">正在执行</div>
                  {runningTasks.map((task) => (
                    <TaskGroupCard key={task.id} task={task} />
                  ))}
                </section>
              ) : null}

              {waitingTasks.length > 0 ? (
                <section className="space-y-2.5" aria-label="等待你确认">
                  <div className="text-micro font-semibold text-confirm">等待你确认</div>
                  {waitingTasks.map((task) => (
                    <TaskGroupCard key={task.id} task={task} />
                  ))}
                </section>
              ) : null}

              {recentTasks.length > 0 ? (
                <section className="space-y-2.5" aria-label="近期完成">
                  <div className="text-micro font-semibold text-ink-muted">近期完成</div>
                  {recentTasks.map((task) => (
                    <TaskGroupCard key={task.id} task={task} />
                  ))}
                </section>
              ) : null}
            </div>
          )
        ) : turns.length === 0 ? (
          isPage ? (
            <div className="pt-16 pb-8 flex flex-col items-center text-center space-y-5">
              <BotAvatar role="core" size={36} status={liveBotStatus} decorative />
              <div className="space-y-1.5">
                <h1 className="text-title font-medium text-ink tracking-tight">
                  有什么想一起推进的？
                </h1>
                <p className="font-editorial text-caption text-ink-muted">Silan，暂且这么叫你。</p>
              </div>
              {onSelectQuickPrompt && resolvedStarters.length > 0 ? (
                <div
                  className="flex flex-wrap items-center justify-center gap-2 max-w-[540px]"
                  aria-label="快捷开场提示"
                >
                  {resolvedStarters.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => onSelectQuickPrompt(prompt)}
                      className="h-7 px-3 rounded-sm border border-hairline bg-surface hover:bg-surface-hover hover:border-subtle text-micro text-ink-secondary hover:text-ink inline-flex items-center transition-colors cursor-pointer select-none"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            <div className="py-8 flex flex-col items-center text-center space-y-3">
              <BotAvatar role="core" size={26} status={liveBotStatus} decorative />
              <div className="space-y-1">
                <div className="text-caption font-medium text-ink">有什么想一起推进的？</div>
                {shortContextLabel ? (
                  <p className="text-micro text-ink-muted">正在关联「{shortContextLabel}」</p>
                ) : null}
              </div>
              {onSelectQuickPrompt && resolvedStarters.length > 0 ? (
                <div
                  className="flex flex-wrap items-center justify-center gap-1.5 pt-1"
                  aria-label="快捷操作提示"
                >
                  {resolvedStarters.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => onSelectQuickPrompt(prompt)}
                      className="h-[26px] rounded-sm border border-hairline bg-surface hover:bg-surface-hover px-2.5 text-micro text-ink-secondary hover:text-ink inline-flex items-center transition-colors cursor-pointer select-none"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          )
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
                <div key={turn.renderKey ?? turn.id}>
                  {turn.role === "user" ? (
                    (() => {
                      const { mentions: turnMentions, cleanContent: userCleanText } =
                        parseUserTurnMentions(turn.content);
                      const hasContextChips =
                        turnMentions.length > 0 ||
                        Boolean(turn.attachmentNames && turn.attachmentNames.length > 0);
                      const userMaxWidthClass = isPage ? "max-w-[78%]" : "max-w-[88%]";

                      return (
                        <div className="group/user-turn flex flex-col items-end">
                          {hasContextChips ? (
                            <div
                              className={cn(
                                "flex flex-wrap items-center justify-end gap-1.5 mb-1.5",
                                userMaxWidthClass,
                              )}
                            >
                              {turnMentions.map((m, mIdx) => {
                                const meta = MENTION_KIND_META[m.kind];
                                const canOpenMention = Boolean(
                                  m.targetId &&
                                    onOpenArtifact &&
                                    (m.kind === "note" || m.kind === "canvas" || m.kind === "bot"),
                                );
                                return canOpenMention ? (
                                  <button
                                    key={`m_${m.kind}_${m.targetId ?? m.label}_${mIdx}`}
                                    type="button"
                                    onClick={() =>
                                      onOpenArtifact!(
                                        m.targetId!,
                                        m.kind as "note" | "canvas" | "bot",
                                      )
                                    }
                                    className="h-6 rounded-sm bg-accent-soft hover:bg-accent-soft/80 text-accent-text px-2 text-micro font-medium inline-flex items-center gap-1 transition-colors cursor-pointer select-none"
                                  >
                                    <Icon name={meta.icon} size={12} className="shrink-0" />
                                    <span className="truncate max-w-[180px]">{m.label}</span>
                                  </button>
                                ) : (
                                  <span
                                    key={`m_${m.kind}_${m.label}_${mIdx}`}
                                    className="h-6 rounded-sm bg-accent-soft text-accent-text px-2 text-micro font-medium inline-flex items-center gap-1 select-none"
                                  >
                                    <Icon name={meta.icon} size={12} className="shrink-0" />
                                    <span className="truncate max-w-[180px]">{m.label}</span>
                                  </span>
                                );
                              })}

                              {turn.attachmentNames?.map((name, aIdx) => (
                                <span
                                  key={`${name}_${aIdx}`}
                                  className="h-6 rounded-sm bg-surface border border-hairline px-2 text-micro text-ink-secondary inline-flex items-center gap-1"
                                >
                                  <Icon
                                    name="paperclip"
                                    size={12}
                                    className="shrink-0 text-ink-muted"
                                  />
                                  <span className="truncate max-w-[180px]">{name}</span>
                                </span>
                              ))}
                            </div>
                          ) : null}

                          {editingTurnId === turn.id && onEditUserTurn ? (
                            <UserTurnInlineEditor
                              initialValue={userCleanText}
                              compact={!isPage}
                              onCancel={() => setEditingTurnId(null)}
                              onCommit={(nextContent) => {
                                setEditingTurnId(null);
                                onEditUserTurn(
                                  turn.id,
                                  rebuildUserTurnWithMentions(turnMentions, nextContent),
                                );
                              }}
                            />
                          ) : (
                            <>
                              <div
                                className={cn(
                                  "rounded-sheet rounded-br-xs bg-recessed px-3.5 py-2.5 text-ui text-ink leading-[1.62] whitespace-pre-wrap break-words",
                                  userMaxWidthClass,
                                )}
                              >
                                {userCleanText}
                              </div>
                              <UserTurnActionToolbar
                                copied={copiedTurnId === turn.id}
                                onCopy={() => onCopyTurn(turn.id, userCleanText)}
                                onStartEdit={
                                  onEditUserTurn && status !== "running"
                                    ? () => setEditingTurnId(turn.id)
                                    : undefined
                                }
                              />
                            </>
                          )}
                        </div>
                      );
                    })()
                  ) : (
                    <div className="group/assistant-turn flex items-start gap-3">
                      <div className="mt-[3px] shrink-0">
                        <BotAvatar role="core" size={22} status={turnBotStatus} decorative />
                      </div>
                      <div className="min-w-0 flex-1 space-y-2.5">
                        {/* 1. ReasoningTrace */}
                        {turn.thinking || turn.thinkingStreaming ? (
                          <ReasoningTrace
                            content={turn.thinking ?? ""}
                            isStreaming={Boolean(turn.thinkingStreaming)}
                            durationMs={turn.thinkingDurationMs}
                          />
                        ) : null}

                        {/* 2. ToolTrace */}
                        {turn.toolCalls && turn.toolCalls.length > 0 ? (
                          <ToolTrace steps={turn.toolCalls} />
                        ) : null}

                        {/* 3. Sleek Sub-Agent Collaborator Rows */}
                        {turn.subAgents && turn.subAgents.length > 0 ? (
                          <div className="space-y-1.5">
                            {turn.subAgents.map((sub) => (
                              <SubAgentCollaborationRow key={sub.id} item={sub} />
                            ))}
                          </div>
                        ) : null}

                        {/* 4. Streamdown Editorial Prose */}
                        {turn.content ? (
                          <div className={isPage ? "silan-prose-page" : "silan-prose"}>
                            <Streamdown plugins={streamdownPlugins} isAnimating={isTurnStreaming}>
                              {turn.content}
                            </Streamdown>
                          </div>
                        ) : isTurnStreaming &&
                          !turn.thinkingStreaming &&
                          !(turn.toolCalls && turn.toolCalls.length > 0) &&
                          !(turn.subAgents && turn.subAgents.length > 0) ? (
                          <div className="min-h-7 flex items-center gap-2 text-caption text-ink-muted py-0.5">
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

                        {/* 5. SourceCitations */}
                        {turn.citations && turn.citations.length > 0 ? (
                          <SourceCitations items={turn.citations} />
                        ) : null}

                        {/* 6. HonestReceipt (including 1-click model configuration CTA for 0-key fallback) */}
                        {(() => {
                          const effectiveReceipt =
                            turn.receipt ??
                            (turn.isLocalFallback && onOpenProviderSettings
                              ? {
                                  id: `${turn.id}:fallback`,
                                  status: "unknown" as const,
                                  headline: "仅整理了本机上下文",
                                  detail: "未配置云端模型密钥，原稿未被修改。",
                                }
                              : undefined);
                          if (!effectiveReceipt) return null;
                          const showConfigureModelAction = Boolean(
                            onOpenProviderSettings &&
                              (turn.isLocalFallback ||
                                /密钥|API Key|未配置|401|未授权/i.test(
                                  `${effectiveReceipt.headline} ${effectiveReceipt.detail}`,
                                )),
                          );
                          return (
                            <HonestReceipt
                              status={effectiveReceipt.status}
                              headline={effectiveReceipt.headline}
                              detail={effectiveReceipt.detail}
                              artifactLabel={effectiveReceipt.artifactLabel}
                              artifacts={effectiveReceipt.artifacts}
                              actionLabel={showConfigureModelAction ? "配置模型服务" : undefined}
                              onAction={showConfigureModelAction ? onOpenProviderSettings : undefined}
                              onOpenArtifact={
                                effectiveReceipt.artifactId && onOpenArtifact
                                  ? () =>
                                      onOpenArtifact(
                                        effectiveReceipt.artifactId!,
                                        effectiveReceipt.artifactKind,
                                        effectiveReceipt.artifactSpaceId,
                                      )
                                  : undefined
                              }
                              onSelectArtifact={
                                onOpenArtifact
                                  ? (art: HonestReceiptArtifactChip) =>
                                      onOpenArtifact(art.id, art.kind, art.spaceId)
                                  : undefined
                              }
                              onUndo={
                                effectiveReceipt.undoable && onUndoReceipt
                                  ? () => onUndoReceipt(effectiveReceipt.id)
                                  : undefined
                              }
                            />
                          );
                        })()}

                        {/* 7. ApprovalSlip */}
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
                                ? (note, grantDecision) =>
                                    onApproveAndContinue(turn.approval!.id, note, grantDecision)
                                : undefined
                            }
                            onReject={(note) => onDecideApproval?.(turn.approval!.id, false, note)}
                          />
                        ) : null}

                        {/* 8. Assistant Hover Turn Action Bar */}
                        {!isTurnStreaming ? (
                          <AssistantTurnActionToolbar
                            turnId={turn.id}
                            content={turn.content}
                            copied={copiedTurnId === turn.id}
                            isLatestCompleted={idx === latestCompletedAssistantIndex}
                            isRunning={status === "running"}
                            compact={!isPage}
                            modelLabel={turn.modelLabel}
                            costLabel={turn.costLabel}
                            providerOptions={providerOptions}
                            onCopy={() => onCopyTurn(turn.id, turn.content)}
                            onRegenerateTurn={onRegenerateTurn}
                            onSaveTurnAsNote={onSaveTurnAsNote}
                          />
                        ) : null}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {status === "running" && !hasStreamingAssistantTail ? (
              <div className="flex items-center gap-3">
                <BotAvatar role="core" size={22} status={liveBotStatus} decorative />
                <div className="min-h-7 flex items-center gap-2 text-caption text-ink-muted">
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

      {panelTab === "chat" ? (
        <StreamScrollCapsule
          hasTurns={turns.length > 0}
          status={status}
          onScrolledChange={onScrolledChange}
        />
      ) : null}
    </StickToBottom>
  );
}
