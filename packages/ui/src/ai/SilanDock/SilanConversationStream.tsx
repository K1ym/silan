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
  type HonestReceiptMoveSpaceOption,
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

export const PAGE_STARTER_PROMPTS: readonly string[] = [
  "帮我整理一份企划提纲",
  "把零散想法梳理成清晰笔记",
  "拆解接下来的行动清单",
];

export const DOCKED_STARTER_PROMPTS: readonly string[] = [
  "梳理当前重点",
  "提炼下一步行动",
  "检查遗漏与风险",
];

const RAW_HTTP_JSON_PREFIX_RX = /^\s*(?:HTTP\s*)?(?:4\d\d|5\d\d)\b[:：]?\s*\{/i;
const RAW_HTTP_STATUS_LINE_RX =
  /^\s*(?:Error:\s*)?(?:HTTP\s*)?(?:400|401|402|403|404|408|409|422|429|500|502|503|504)\b[:：\s-]/i;
const ERROR_MESSAGE_HINT_RX =
  /\b(?:overload|overloaded|rate[\s_-]*limit|too many requests|quota|service unavailable|bad gateway|gateway timeout|internal server error|upstream|fetch failed|network error|ECONN|ETIMEDOUT|unauthorized|invalid api key)\b/i;

function extractRawJsonErrorSummary(raw: string, forceErrorHint = false): string | null {
  const trimmed = raw.trim();
  const braceStart = trimmed.indexOf("{");
  const braceEnd = trimmed.lastIndexOf("}");
  const hasHttpPrefix = /^\s*(?:Error:\s*)?(?:HTTP\s*)?(?:4\d\d|5\d\d)\b/i.test(trimmed);
  if (braceStart < 0 || braceEnd <= braceStart || (braceStart > 0 && !hasHttpPrefix)) return null;
  try {
    const parsed = JSON.parse(trimmed.slice(braceStart, braceEnd + 1)) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const errObj = parsed.error && typeof parsed.error === "object" ? (parsed.error as Record<string, unknown>) : null;
    const nestedMsg = errObj ? String(errObj.message ?? "") : typeof parsed.error === "string" ? parsed.error : "";
    const topMsg = typeof parsed.message === "string" ? parsed.message : "";
    const isErrorObject =
      hasHttpPrefix ||
      "error" in parsed ||
      "statusCode" in parsed ||
      (Object.keys(parsed).length <= 4 && typeof parsed.message === "string" && (forceErrorHint || ERROR_MESSAGE_HINT_RX.test(parsed.message)));
    if (!isErrorObject) return null;
    const codeStr = String(parsed.status ?? parsed.statusCode ?? parsed.code ?? errObj?.code ?? "");
    return `${trimmed.slice(0, braceStart)} ${codeStr} ${nestedMsg} ${topMsg}`.trim();
  } catch {
    return null;
  }
}

export function formatFriendlyModelError(raw: string, forceError = false): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return forceError ? "模型连接异常，请检查网络或切换模型。" : null;
  const parsedJsonSummary = extractRawJsonErrorSummary(trimmed, forceError);
  const isRawTechnical =
    parsedJsonSummary !== null ||
    RAW_HTTP_JSON_PREFIX_RX.test(trimmed) ||
    RAW_HTTP_STATUS_LINE_RX.test(trimmed) ||
    /^(?:TypeError|FetchError|NetworkError|AbortError|Error):\s*(?:fetch failed|network|upstream|socket|ECONN|ETIMEDOUT)/i.test(trimmed) ||
    (forceError && !/[\u4e00-\u9fff]/.test(trimmed));
  if (!isRawTechnical) return null;
  const probe = `${trimmed} ${parsedJsonSummary ?? ""}`;
  if (/\b429\b|rate[\s_-]*limit|too many requests|quota/i.test(probe)) {
    return "请求过于频繁，请稍后重试或切换其他模型。";
  }
  if (/\b5\d\d\b|overload|service unavailable|bad gateway|gateway timeout|internal server error|upstream/i.test(probe)) {
    return "模型服务暂时繁忙，可重试或切换其他模型。";
  }
  return "模型连接异常，请检查网络或切换模型。";
}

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
  readonly moveSpaceOptions?: readonly HonestReceiptMoveSpaceOption[];
  readonly onMoveArtifactSpace?: (
    artifact: HonestReceiptArtifactChip,
    targetSpaceId: string,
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
  moveSpaceOptions,
  onMoveArtifactSpace,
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
        className={cn(
          isPage
            ? "max-w-[700px] mx-auto px-5 py-6 space-y-6"
            : "px-3.5 py-3 space-y-4",
          panelTab === "chat" && turns.length === 0 && "min-h-full flex flex-col justify-center",
        )}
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
            <div className="py-8 flex flex-col items-center text-center space-y-5">
              <BotAvatar role="core" size={40} status={liveBotStatus} decorative />
              <h1 className="font-editorial text-display font-normal tracking-tight text-ink">
                Silan，暂且这么叫你。
              </h1>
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
            <div className="py-6 flex flex-col items-center text-center space-y-3">
              <BotAvatar role="core" size={32} status={liveBotStatus} decorative />
              <div className="space-y-1">
                <div className="font-editorial text-display font-normal tracking-tight text-ink">
                  Silan，暂且这么叫你。
                </div>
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
                      className="h-7 rounded-sm border border-hairline bg-surface hover:bg-surface-hover px-2.5 text-micro text-ink-secondary hover:text-ink inline-flex items-center transition-colors cursor-pointer select-none"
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
                    (() => {
                      const formattedContentError = !isTurnStreaming
                        ? formatFriendlyModelError(turn.content, Boolean(turn.isError))
                        : null;
                      const formattedReceiptDetailError = turn.receipt?.detail
                        ? formatFriendlyModelError(turn.receipt.detail, false)
                        : null;
                      const isFailedAssistantTurn =
                        !isTurnStreaming &&
                        (Boolean(turn.isError) ||
                          formattedContentError !== null ||
                          formattedReceiptDetailError !== null ||
                          turn.receipt?.status === "interrupted");

                      const baseEffectiveReceipt =
                        turn.receipt ??
                        (turn.isLocalFallback && onOpenProviderSettings
                          ? {
                              id: `${turn.id}:fallback`,
                              status: "unknown" as const,
                              headline: "仅整理了本机上下文",
                              detail: "未配置云端模型密钥，原稿未被修改。",
                            }
                          : undefined);

                      const showConfigureModelAction = Boolean(
                        baseEffectiveReceipt &&
                          onOpenProviderSettings &&
                          (turn.isLocalFallback ||
                            /密钥|API Key|未配置|401|未授权/i.test(
                              `${baseEffectiveReceipt.headline} ${baseEffectiveReceipt.detail}`,
                            )),
                      );

                      const rawContentTrimmed = turn.content.trim();
                      const contentMentionsMissingKey =
                        /未配置[^。\n]*密钥|尚未配置[^。\n]*(?:密钥|模型)/.test(rawContentTrimmed);
                      const contentRemainderWithoutKeyNotice = contentMentionsMissingKey
                        ? rawContentTrimmed
                            .replace(
                              /^(?:当前)?(?:尚)?未配置[^。；;\n]*密钥[^。；;\n]*[。；;\s]*/,
                              "",
                            )
                            .trim()
                        : rawContentTrimmed;
                      const suppressRedundantFallbackBubble = Boolean(
                        turn.isLocalFallback &&
                          baseEffectiveReceipt &&
                          contentMentionsMissingKey &&
                          contentRemainderWithoutKeyNotice.length === 0,
                      );

                      const displayContent = suppressRedundantFallbackBubble
                        ? ""
                        : formattedContentError ??
                          (turn.isError && !rawContentTrimmed && !baseEffectiveReceipt
                            ? "模型连接异常，请检查网络或切换模型。"
                            : turn.content);

                      const isCalmErrorBanner = Boolean(
                        !isTurnStreaming &&
                          (formattedContentError !== null || Boolean(turn.isError)) &&
                          displayContent.trim().length > 0,
                      );

                      const hasActionableReceipt = Boolean(
                        baseEffectiveReceipt &&
                          ((baseEffectiveReceipt.artifacts &&
                            baseEffectiveReceipt.artifacts.length > 0) ||
                            baseEffectiveReceipt.artifactId ||
                            (baseEffectiveReceipt.undoable && onUndoReceipt) ||
                            showConfigureModelAction),
                      );

                      const shouldRenderReceipt = Boolean(
                        baseEffectiveReceipt && (!isCalmErrorBanner || hasActionableReceipt),
                      );

                      const sanitizedReceiptDetail = (() => {
                        if (!baseEffectiveReceipt) return "";
                        if (formattedReceiptDetailError) {
                          return formattedReceiptDetailError === displayContent.trim()
                            ? ""
                            : formattedReceiptDetailError;
                        }
                        let nextDetail = baseEffectiveReceipt.detail;
                        if (
                          turn.isLocalFallback &&
                          !suppressRedundantFallbackBubble &&
                          contentMentionsMissingKey
                        ) {
                          nextDetail = nextDetail
                            .replace(/(?:当前)?(?:尚)?未配置[^，,、。；;\n]*密钥[，,、。；;\s]*/g, "")
                            .trim();
                        }
                        if (displayContent.trim() && nextDetail.trim() === displayContent.trim()) {
                          return "";
                        }
                        return nextDetail;
                      })();

                      const resolvedReceiptArtifacts = (() => {
                        if (!baseEffectiveReceipt) return undefined;
                        if (baseEffectiveReceipt.artifacts?.length) {
                          if (!baseEffectiveReceipt.artifactSpaceName) return baseEffectiveReceipt.artifacts;
                          return baseEffectiveReceipt.artifacts.map((art) =>
                            !art.spaceName && (!baseEffectiveReceipt.artifactId || art.id === baseEffectiveReceipt.artifactId)
                              ? { ...art, spaceName: baseEffectiveReceipt.artifactSpaceName, spaceId: art.spaceId ?? baseEffectiveReceipt.artifactSpaceId }
                              : art,
                          );
                        }
                        if (baseEffectiveReceipt.artifactId && baseEffectiveReceipt.artifactSpaceName) {
                          return [{
                            id: baseEffectiveReceipt.artifactId,
                            kind: baseEffectiveReceipt.artifactKind ?? ("note" as const),
                            title: baseEffectiveReceipt.artifactLabel ?? "打开",
                            spaceId: baseEffectiveReceipt.artifactSpaceId,
                            spaceName: baseEffectiveReceipt.artifactSpaceName,
                          }];
                        }
                        return undefined;
                      })();

                      return (
                        <div className="group/assistant-turn flex items-start gap-3">
                          <div className="mt-[3px] shrink-0">
                            <BotAvatar
                              role="core"
                              size={22}
                              status={isFailedAssistantTurn ? "interrupted" : turnBotStatus}
                              decorative
                            />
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

                            {/* 4. Calm Friendly Error Card OR Streamdown Editorial Prose */}
                            {isCalmErrorBanner ? (
                              <div
                                role="status"
                                className="rounded-card bg-recessed px-3.5 py-2.5 flex items-start gap-2 text-caption text-ink-secondary"
                              >
                                <Icon
                                  name="alert"
                                  size="sm"
                                  className="text-confirm shrink-0 mt-0.5"
                                />
                                <span>{displayContent}</span>
                              </div>
                            ) : displayContent ? (
                              <div className={isPage ? "silan-prose-page" : "silan-prose"}>
                                <Streamdown
                                  plugins={streamdownPlugins}
                                  isAnimating={isTurnStreaming}
                                >
                                  {displayContent}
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
                                  {statusSummary
                                    ? `正在处理「${statusSummary}」…`
                                    : "正在思考与核对…"}
                                </span>
                              </div>
                            ) : null}

                            {/* 5. SourceCitations */}
                            {turn.citations && turn.citations.length > 0 ? (
                              <SourceCitations items={turn.citations} />
                            ) : null}

                            {/* 6. HonestReceipt */}
                            {shouldRenderReceipt && baseEffectiveReceipt ? (
                              <HonestReceipt
                                status={baseEffectiveReceipt.status}
                                headline={
                                  formatFriendlyModelError(baseEffectiveReceipt.headline, false) ??
                                  baseEffectiveReceipt.headline
                                }
                                detail={sanitizedReceiptDetail}
                                artifactLabel={baseEffectiveReceipt.artifactLabel}
                                artifacts={resolvedReceiptArtifacts}
                                moveSpaceOptions={moveSpaceOptions}
                                onMoveArtifactSpace={onMoveArtifactSpace}
                                actionLabel={showConfigureModelAction ? "配置模型服务" : undefined}
                                onAction={
                                  showConfigureModelAction ? onOpenProviderSettings : undefined
                                }
                                onOpenArtifact={
                                  baseEffectiveReceipt.artifactId && onOpenArtifact
                                    ? () =>
                                        onOpenArtifact(
                                          baseEffectiveReceipt.artifactId!,
                                          baseEffectiveReceipt.artifactKind,
                                          baseEffectiveReceipt.artifactSpaceId,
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
                                  baseEffectiveReceipt.undoable && onUndoReceipt
                                    ? () => onUndoReceipt(baseEffectiveReceipt.id)
                                    : undefined
                                }
                              />
                            ) : null}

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
                                onApprove={(note) =>
                                  onDecideApproval?.(turn.approval!.id, true, note)
                                }
                                onApproveWithGrant={
                                  onApproveWithGrant
                                    ? (reason, grantDecision) =>
                                        onApproveWithGrant(
                                          turn.approval!.id,
                                          reason,
                                          grantDecision,
                                        )
                                    : undefined
                                }
                                onApproveAndContinue={
                                  onApproveAndContinue
                                    ? (note, grantDecision) =>
                                        onApproveAndContinue(
                                          turn.approval!.id,
                                          note,
                                          grantDecision,
                                        )
                                    : undefined
                                }
                                onReject={(note) =>
                                  onDecideApproval?.(turn.approval!.id, false, note)
                                }
                              />
                            ) : null}

                            {/* 8. Assistant Hover Turn Action Bar */}
                            {!isTurnStreaming ? (
                              <AssistantTurnActionToolbar
                                turnId={turn.id}
                                content={displayContent}
                                isError={isFailedAssistantTurn}
                                copied={copiedTurnId === turn.id}
                                isLatestCompleted={idx === latestCompletedAssistantIndex}
                                isRunning={status === "running"}
                                compact={!isPage}
                                modelLabel={turn.modelLabel}
                                costLabel={turn.costLabel}
                                providerOptions={providerOptions}
                                onCopy={() => onCopyTurn(turn.id, displayContent)}
                                onRegenerateTurn={onRegenerateTurn}
                                onSaveTurnAsNote={onSaveTurnAsNote}
                              />
                            ) : null}
                          </div>
                        </div>
                      );
                    })()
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
