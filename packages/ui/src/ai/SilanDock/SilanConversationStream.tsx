import { useEffect, useMemo, useState } from "react";
import { Streamdown, type CodeHighlighterPlugin } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { StickToBottom } from "use-stick-to-bottom";
import { Icon } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";
import { BaseCollapsible } from "../../primitives/BaseCollapsible.tsx";
import { ApprovalSlip, type ApprovalGrantDecision } from "../ApprovalSlip/ApprovalSlip.tsx";
import { BotAvatar, normalizeSilanBotStatus, type SilanBotRole } from "../BotAvatar/BotAvatar.tsx";
import {
  HonestReceipt,
  type HonestReceiptArtifactChip,
} from "../HonestReceipt/HonestReceipt.tsx";
import { ReasoningTrace } from "../ReasoningTrace/ReasoningTrace.tsx";
import { SourceCitations } from "../SourceCitations/SourceCitations.tsx";
import { ToolTrace } from "../ToolTrace/ToolTrace.tsx";
import type {
  SilanDockStatus,
  SilanDockTask,
  SilanDockTurn,
  SilanSubAgentItem,
} from "./SilanDock.tsx";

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

function resolveBotRole(rawRole?: string): SilanBotRole {
  if (
    rawRole === "researcher" ||
    rawRole === "writer" ||
    rawRole === "planner" ||
    rawRole === "verifier" ||
    rawRole === "coder" ||
    rawRole === "core"
  ) {
    return rawRole;
  }
  if (!rawRole) return "researcher";
  const lower = rawRole.toLowerCase();
  if (lower.includes("write") || lower.includes("edit") || lower.includes("文")) return "writer";
  if (lower.includes("plan") || lower.includes("策")) return "planner";
  if (lower.includes("verif") || lower.includes("review") || lower.includes("审")) return "verifier";
  if (lower.includes("code") || lower.includes("dev")) return "coder";
  return "researcher";
}

function sanitizeCollaboratorText(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/\[(?:sub_[a-zA-Z0-9_-]+|col_[a-zA-Z0-9_-]+|S2|internal|subagent)\]/gi, "")
    .replace(/子智能体协作者|异步子代理|子智能体/g, "协作者")
    .trim();
  return cleaned || fallback;
}

function SubAgentCollaborationCard({ item }: { readonly item: SilanSubAgentItem }) {
  const [expanded, setExpanded] = useState(false);
  const role = resolveBotRole(item.role);
  const hasSummary = Boolean(item.summary && item.summary.trim().length > 0);
  const displayTitle = sanitizeCollaboratorText(item.agentName, "协作者");
  const displayObjective = sanitizeCollaboratorText(item.objective, "执行协作任务");
  const statusLabel =
    item.status === "running" ? "协作执行中" : item.status === "done" ? "已完成" : "异常";

  return (
    <div
      className="rounded-card bg-recessed p-3.5 space-y-2"
      aria-label={`协作者：${displayTitle}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <BotAvatar
            role={role}
            size={24}
            status={item.status === "running" ? "running" : "idle"}
            decorative
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-caption font-semibold text-ink truncate">
                {displayTitle}
              </span>
              {item.roleLabel ? (
                <span className="text-micro text-ink-muted truncate">· {item.roleLabel}</span>
              ) : null}
            </div>
            <p className="text-caption text-ink-secondary line-clamp-2">{displayObjective}</p>
          </div>
        </div>

        <span
          className={cn(
            "text-micro px-2 py-0.5 rounded-pill font-medium shrink-0",
            item.status === "running" && "bg-accent-soft text-accent-text",
            item.status === "done" && "bg-success-surface text-success",
            item.status === "error" && "bg-danger-surface text-danger",
          )}
        >
          {statusLabel}
        </span>
      </div>

      {hasSummary ? (
        <BaseCollapsible
          open={expanded}
          onOpenChange={setExpanded}
          triggerClassName="inline-flex items-center gap-1 text-micro font-medium text-ink-muted hover:text-ink transition-colors cursor-pointer select-none"
          trigger={
            <>
              <span>{expanded ? "收起协作结论" : "查看协作结论"}</span>
              <Icon
                name="chevronDown"
                size="sm"
                className={cn("transition-transform", expanded && "rotate-180")}
              />
            </>
          }
          panelClassName="pt-2"
        >
          <div className="rounded-control bg-surface p-3 text-caption text-ink-secondary whitespace-pre-wrap break-words max-h-48 overflow-y-auto">
            {item.summary}
          </div>
        </BaseCollapsible>
      ) : null}
    </div>
  );
}

function TaskGroupCard({ task }: { readonly task: SilanDockTask }) {
  return (
    <div className="rounded-card bg-recessed p-4 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-ui font-medium text-ink truncate">{task.title}</span>
        <span
          className={cn(
            "text-micro px-2 py-1 rounded-pill font-medium shrink-0",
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
  const hasActiveToolMutation =
    status === "running" &&
    Boolean(
      lastTurn?.toolCalls?.some((tc) => tc.status === "running") ||
        lastTurn?.subAgents?.some((sa) => sa.status === "running"),
    );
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

  const runningTasks = useMemo(() => tasks.filter((t) => t.status === "running"), [tasks]);
  const waitingTasks = useMemo(() => tasks.filter((t) => t.status === "waiting"), [tasks]);
  const recentTasks = useMemo(
    () => tasks.filter((t) => t.status !== "running" && t.status !== "waiting"),
    [tasks],
  );

  return (
    <StickToBottom
      className="flex-1 min-h-0 overflow-y-auto relative"
      resize={hasActiveToolMutation ? "instant" : "smooth"}
      initial="instant"
    >
      <StickToBottom.Content
        className={
          isPage
            ? "max-w-[740px] mx-auto px-4 sm:px-8 pt-6 pb-8 space-y-6"
            : "p-4 space-y-6"
        }
      >
        {panelTab === "queue" ? (
          tasks.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <div className="text-ui font-medium text-ink-secondary">思岚当前处于待命状态</div>
              <p className="text-micro text-ink-muted">正在执行的委托、待确认事项与近期完成结果会呈现在这里。</p>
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
          <div className="py-12 text-center space-y-2">
            <div className="flex justify-center">
              <BotAvatar role="core" size={44} status={liveBotStatus} decorative />
            </div>
            <div className="text-ui font-medium text-ink">思岚已就绪</div>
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
                <div key={turn.renderKey ?? turn.id}>
                  {turn.role === "user" ? (
                    <div className="flex justify-end">
                      <div
                        className={cn(
                          "bg-recessed text-ink rounded-card space-y-2",
                          isPage
                            ? "max-w-[82%] px-4 py-3 text-body"
                            : "max-w-[86%] px-3 py-2 text-ui",
                        )}
                      >
                        {turn.attachmentNames && turn.attachmentNames.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {turn.attachmentNames.map((name, aIdx) => (
                              <span
                                key={`${name}_${aIdx}`}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-sm bg-surface text-micro text-ink-secondary"
                              >
                                <Icon name="paperclip" size="sm" />
                                <span className="truncate max-w-[180px]">{name}</span>
                              </span>
                            ))}
                          </div>
                        ) : null}
                        <div className="whitespace-pre-wrap break-words">{turn.content}</div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start gap-3">
                      <div className="pt-1 shrink-0">
                        <BotAvatar role="core" size={turnAvatarSize} status={turnBotStatus} decorative />
                      </div>
                      <div className="flex-1 min-w-0 space-y-3">
                        {/* 1. Calm Steady ReasoningTrace */}
                        {turn.thinking || turn.thinkingStreaming ? (
                          <ReasoningTrace
                            content={turn.thinking ?? ""}
                            isStreaming={Boolean(turn.thinkingStreaming)}
                            durationMs={turn.thinkingDurationMs}
                          />
                        ) : null}

                        {/* 2. Vertical ToolTrace Timeline */}
                        {turn.toolCalls && turn.toolCalls.length > 0 ? (
                          <ToolTrace steps={turn.toolCalls} />
                        ) : null}

                        {/* 2.5 Dedicated Sub-Agent Collaboration Cards */}
                        {turn.subAgents && turn.subAgents.length > 0 ? (
                          <div className="space-y-2.5">
                            {turn.subAgents.map((sub) => (
                              <SubAgentCollaborationCard key={sub.id} item={sub} />
                            ))}
                          </div>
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
                        ) : isTurnStreaming &&
                          !turn.thinkingStreaming &&
                          !(turn.toolCalls && turn.toolCalls.length > 0) &&
                          !(turn.subAgents && turn.subAgents.length > 0) ? (
                          <div className="min-h-7 flex items-center gap-2 text-caption text-ink-muted py-1">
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

                        {/* 4. SourceCitations */}
                        {turn.citations && turn.citations.length > 0 ? (
                          <SourceCitations items={turn.citations} />
                        ) : null}

                        {/* 5. ApprovalSlip */}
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

                        {/* 6. HonestReceipt (Artifact chips or actionable interrupted/fallback notice) */}
                        {turn.receipt ? (
                          <HonestReceipt
                            status={turn.receipt.status}
                            headline={turn.receipt.headline}
                            detail={turn.receipt.detail}
                            artifactLabel={turn.receipt.artifactLabel}
                            artifacts={turn.receipt.artifacts}
                            onOpenArtifact={
                              turn.receipt.artifactId && onOpenArtifact
                                ? () =>
                                    onOpenArtifact(
                                      turn.receipt!.artifactId!,
                                      turn.receipt!.artifactKind,
                                      turn.receipt!.artifactSpaceId,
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
    </StickToBottom>
  );
}
