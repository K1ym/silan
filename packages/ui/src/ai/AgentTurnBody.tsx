import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { cn } from "../lib/cn";
import type {
  ApprovalItem,
  BatchConfirmItem,
  ExecutionNoticeItem,
  ExecutionStepItem,
  FailoverNoticeItem,
  SecretRedactor,
  SilanTone,
  ToolCallDisplayItem,
} from "../lib/types";
import { ApprovalCard } from "./ApprovalCard";
import { BatchConfirmCard, type BatchConfirmAction } from "./BatchConfirmCard";
import { ChannelFailoverNotice } from "./ChannelFailoverNotice";
import { EmptyReplyNotice } from "./EmptyReplyNotice";
import { ExecutionStepList } from "./ExecutionStepList";
import { ExecutionTimeline, type ExecutionTimelineProps, type SettledTimelineCopy } from "./ExecutionTimeline";
import { LoadingState } from "./LoadingState";
import type { ShikiHighlightFn } from "./ShikiCodeBlock";
import { StreamingMarkdown } from "./StreamingMarkdown";
import { StreamingText } from "./StreamingText";
import { ThinkingState } from "./ThinkingState";
import { ToolChips } from "./ToolChips";
import { AgentTurnHeader } from "./TurnChromeView";

const MAX_HANDOFF_ENTRIES = 64;
const thinkingExpandedMap = new Map<string, boolean>();
const recentlyStreamedMap = new Map<string, number>();

function trimMap<T>(map: Map<string, T>): void {
  while (map.size > MAX_HANDOFF_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function thinkingFingerprint(thinking?: string): string | null {
  const trimmed = thinking?.trim();
  return trimmed ? `fp:${trimmed.length}:${trimmed.slice(0, 64)}` : null;
}

export function getThinkingExpanded(keys: readonly (string | null | undefined)[]): boolean | undefined {
  for (const k of keys) if (k && thinkingExpandedMap.has(k)) return thinkingExpandedMap.get(k);
  return undefined;
}

export function setThinkingExpanded(keys: readonly (string | null | undefined)[], expanded: boolean): void {
  for (const k of keys) {
    if (!k) continue;
    thinkingExpandedMap.delete(k);
    thinkingExpandedMap.set(k, expanded);
  }
  trimMap(thinkingExpandedMap);
}

export function markTurnStreamed(keys: readonly (string | null | undefined)[]): void {
  const now = Date.now();
  for (const k of keys) {
    if (!k) continue;
    recentlyStreamedMap.delete(k);
    recentlyStreamedMap.set(k, now);
  }
  trimMap(recentlyStreamedMap);
}

export function wasTurnRecentlyStreamed(keys: readonly (string | null | undefined)[], windowMs = 4000): boolean {
  const now = Date.now();
  for (const k of keys) {
    if (!k) continue;
    const ts = recentlyStreamedMap.get(k);
    if (ts !== undefined && now - ts <= windowMs) return true;
  }
  return false;
}

export type AgentTurnProseMeta = {
  spaceId?: string | null;
  botId?: string | null;
  isRole?: boolean;
  speakerName?: string;
};

export type AgentTurnExecutionTimelineInput = {
  summaryLine: string;
  statusLabel: string;
  statusTone: SilanTone;
  harnessLabel?: string;
  steps?: readonly ExecutionStepItem[];
  liveSteps?: readonly ExecutionStepItem[];
  notice?: ExecutionNoticeItem | null;
  canInterject?: boolean;
  wakeRejectedCopy?: string | null;
  settledCopy?: SettledTimelineCopy | null;
  defaultOpen?: boolean;
  onInterject?: ExecutionTimelineProps["onInterject"];
};

export type AgentTurnBodyProps = {
  isRole?: boolean;
  showHeader?: boolean;
  speakerName?: string;
  speakerHandle?: string;
  autoAttachedBot?: boolean;
  headerIcon?: ReactNode;
  headerMeta?: ReactNode;

  thinking?: string;
  thinkingStartedAtMs?: number;
  thinkingElapsedMs?: number;
  showThinkingElapsed?: boolean;
  isStreaming?: boolean;
  hasAnswerText?: boolean;
  thinkingKeys?: readonly (string | null | undefined)[];

  toolCalls?: readonly ToolCallDisplayItem[];
  executionTimeline?: AgentTurnExecutionTimelineInput | null;
  executionSteps?: readonly ExecutionStepItem[];
  executionNotice?: ExecutionNoticeItem | null;
  approvals?: readonly ApprovalItem[];
  approvalBusyIds?: ReadonlySet<string>;
  approvalSpaceName?: string | null;
  onAuthorizeApproval?: (id: string) => void;
  onCancelApproval?: (id: string) => void;
  onSnoozeApproval?: (id: string) => void;
  failoverNotice?: FailoverNoticeItem | null;
  onDismissFailover?: () => void;
  batchConfirm?: BatchConfirmItem | null;
  batchConfirmLoading?: boolean;
  batchConfirmBusyAction?: BatchConfirmAction | null;
  onApproveBatch?: (continueRun: boolean) => Promise<void> | void;
  onRejectBatch?: () => Promise<void> | void;
  onUndoBatch?: () => Promise<void> | void;

  answerText?: string;
  paceStreamingText?: boolean;
  highlightCode?: ShikiHighlightFn;
  showCodeLineNumbers?: boolean;
  dark?: boolean;
  proseMeta?: AgentTurnProseMeta;
  onSelectCitation?: (citationId: string) => void;

  showEmptyReply?: boolean;
  turnId?: string;
  stopReason?: string;
  retryDisabled?: boolean;
  onRetry?: () => void;
  onRetryTurn?: (turnId: string) => void;
  waitingLabel?: string;
  errorMessage?: string | null;

  redactor?: SecretRedactor;
  onNotify?: (msg: string) => void;
  animate?: boolean;
  className?: string;
  children?: ReactNode;
};

/**
 * Shared pure props-only visual anatomy for live and committed agent turns:
 * unified `gap-2.5` rhythm, live -> committed `ThinkingState` handoff,
 * structured AI sub-cards, and `data-silan-prose` selection-anchor semantics.
 */
export const AgentTurnBody = memo(function AgentTurnBody({
  isRole = false,
  showHeader = false,
  speakerName = "Silan",
  speakerHandle,
  autoAttachedBot = false,
  headerIcon,
  headerMeta,
  thinking,
  thinkingStartedAtMs,
  thinkingElapsedMs,
  showThinkingElapsed,
  isStreaming = false,
  hasAnswerText,
  thinkingKeys,
  toolCalls,
  executionTimeline = null,
  executionSteps,
  executionNotice = null,
  approvals,
  approvalBusyIds,
  approvalSpaceName,
  onAuthorizeApproval,
  onCancelApproval,
  onSnoozeApproval,
  failoverNotice = null,
  onDismissFailover,
  batchConfirm = null,
  batchConfirmLoading = false,
  batchConfirmBusyAction = null,
  onApproveBatch,
  onRejectBatch,
  onUndoBatch,
  answerText,
  paceStreamingText = true,
  highlightCode,
  showCodeLineNumbers = false,
  dark,
  proseMeta,
  onSelectCitation,
  showEmptyReply = false,
  turnId,
  stopReason,
  retryDisabled = false,
  onRetry,
  onRetryTurn,
  waitingLabel,
  errorMessage = null,
  redactor,
  onNotify,
  animate = false,
  className,
  children,
}: AgentTurnBodyProps) {
  const allKeys = useMemo(() => [...(thinkingKeys ?? []), thinkingFingerprint(thinking)], [thinkingKeys, thinking]);
  const [expandedOverride, setExpandedOverride] = useState<boolean | undefined>(() => getThinkingExpanded(allKeys));

  useEffect(() => {
    if (expandedOverride !== undefined) {
      setThinkingExpanded(allKeys, expandedOverride);
    } else {
      const existing = getThinkingExpanded(allKeys);
      if (existing !== undefined) setExpandedOverride(existing);
    }
  }, [allKeys, expandedOverride]);

  const handleThinkingToggle = useCallback(
    (next: boolean) => {
      setExpandedOverride(next);
      setThinkingExpanded(allKeys, next);
    },
    [allKeys],
  );

  const effectiveHasAnswer = hasAnswerText ?? Boolean(answerText?.trim());
  const hasAnswerProse = Boolean(answerText && answerText.trim().length > 0);
  const showStandaloneSteps =
    !executionTimeline && ((executionSteps && executionSteps.length > 0) || Boolean(executionNotice));

  return (
    <div
      className={cn(
        "group/turn flex flex-col gap-2.5",
        animate && "anim-fade-up",
        isRole && "border-l-2 border-line-strong pl-4",
        className,
      )}
    >
      {showHeader && (
        <AgentTurnHeader
          speakerName={speakerName}
          speakerHandle={speakerHandle}
          autoAttachedBot={autoAttachedBot}
          icon={headerIcon}
          meta={headerMeta}
        />
      )}

      {thinking && (
        <ThinkingState
          thinking={thinking}
          isStreaming={isStreaming}
          hasAnswerText={effectiveHasAnswer}
          expanded={expandedOverride}
          onToggle={handleThinkingToggle}
          startedAtMs={thinkingStartedAtMs}
          elapsedMs={thinkingElapsedMs}
          showElapsed={showThinkingElapsed}
        />
      )}

      {toolCalls && toolCalls.length > 0 && <ToolChips items={toolCalls} redactor={redactor} />}

      {executionTimeline && (
        <ExecutionTimeline
          summaryLine={executionTimeline.summaryLine}
          statusLabel={executionTimeline.statusLabel}
          statusTone={executionTimeline.statusTone}
          harnessLabel={executionTimeline.harnessLabel}
          steps={executionTimeline.steps}
          liveSteps={executionTimeline.liveSteps}
          notice={executionTimeline.notice}
          isStreaming={isStreaming}
          canInterject={executionTimeline.canInterject}
          wakeRejectedCopy={executionTimeline.wakeRejectedCopy}
          settledCopy={executionTimeline.settledCopy}
          defaultOpen={executionTimeline.defaultOpen}
          redactor={redactor}
          onInterject={executionTimeline.onInterject}
        />
      )}

      {showStandaloneSteps && (
        <ExecutionStepList
          steps={executionSteps ?? []}
          notice={executionNotice}
          isStreaming={isStreaming}
          redactor={redactor}
        />
      )}

      {(batchConfirm || batchConfirmLoading) && (
        <BatchConfirmCard
          item={batchConfirm}
          loading={batchConfirmLoading}
          busyAction={batchConfirmBusyAction}
          onApprove={onApproveBatch}
          onReject={onRejectBatch}
          onUndo={onUndoBatch}
        />
      )}

      {approvals && approvals.length > 0 && (
        <div className="flex flex-col gap-2">
          {approvals.map((item) => (
            <ApprovalCard
              key={item.id}
              item={item}
              spaceName={approvalSpaceName}
              busy={approvalBusyIds?.has(item.id) ?? false}
              onAuthorize={onAuthorizeApproval}
              onCancel={onCancelApproval}
              onSnooze={onSnoozeApproval}
            />
          ))}
        </div>
      )}

      {failoverNotice && (
        <ChannelFailoverNotice item={failoverNotice} variant="inline" onDismiss={onDismissFailover} />
      )}

      {waitingLabel && isStreaming && !effectiveHasAnswer && <LoadingState label={waitingLabel} compact />}

      {hasAnswerProse && answerText && (
        <div
          data-silan-prose="true"
          data-agent-prose="true"
          data-turn-space-id={proseMeta?.spaceId ?? ""}
          data-turn-bot-id={proseMeta?.botId ?? ""}
          data-turn-is-role={(proseMeta?.isRole ?? isRole) ? "true" : "false"}
          data-turn-speaker={proseMeta?.speakerName ?? speakerName}
        >
          {isStreaming && paceStreamingText ? (
            <StreamingText
              content={answerText}
              isStreaming={isStreaming}
              highlightCode={highlightCode}
              showLineNumbers={showCodeLineNumbers}
              dark={dark}
              onSelectCitation={onSelectCitation}
              onNotify={onNotify}
            />
          ) : (
            <StreamingMarkdown
              content={answerText}
              isStreaming={isStreaming}
              highlightCode={highlightCode}
              showLineNumbers={showCodeLineNumbers}
              dark={dark}
              onSelectCitation={onSelectCitation}
              onNotify={onNotify}
            />
          )}
        </div>
      )}

      {showEmptyReply && !effectiveHasAnswer && !isStreaming && (
        <EmptyReplyNotice
          turnId={turnId}
          stopReason={stopReason}
          disabled={retryDisabled}
          onRetry={onRetry}
          onRetryTurn={onRetryTurn}
        />
      )}

      {errorMessage && (
        <div role="alert" className="rounded-row border border-line-danger bg-red-tint px-3 py-2 text-meta text-ink">
          未完成：{errorMessage}
        </div>
      )}

      {children}
    </div>
  );
});
