import { memo, useEffect, useState } from "react";
import { CaretDown, CaretRight, CheckCircle, CodeBlock, Pulse, WarningCircle } from "@/ui/icons";
import {
  describeS2Status,
  formatS2ToolLabel,
  formatStepDuration,
  isS2ToolName,
} from "@/lib/s2TimelineSummary";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { S2LiveToolStep, S2RuntimeNotice } from "@/lib/v055Contracts";
import { resolveToolDisplayName } from "@/ui/ai/ToolChips";
import { Badge } from "@/ui/Badge";
import { useSilanReducedMotion } from "@/ui/SilanMotionProvider";
import { cn } from "@/lib/cn";

const NOTICE_KIND_LABELS: Record<string, string> = {
  compaction: "上下文整理",
  context_compaction: "上下文整理",
  retry: "自动重试",
  transient_retry: "自动重试",
  steering: "已接收插话",
  steer: "已接收插话",
  follow_up: "后续补充",
  folding: "阶段归档",
};

export function formatRuntimeNoticeLabel(kind: string): string {
  const key = kind.trim().toLowerCase();
  return NOTICE_KIND_LABELS[key] ?? "处理中";
}

function resolveStepTitle(toolName: string): string {
  return isS2ToolName(toolName) ? formatS2ToolLabel(toolName) : resolveToolDisplayName(toolName);
}

/**
 * Real-time S2 tool step list + restrained runtime notice (AffectUI pattern):
 * - Live `tabular-nums` elapsed timer ticks ONLY while at least one step is `"running"`.
 * - Respects `useSilanReducedMotion()` (slows tick cadence and disables pulse animation).
 * - Uses canonical Silan status labels ONLY (`思考中 / 处理中 / 等待确认 / 已完成 / 未完成`).
 * - Deliberately omits `role="status"` so `StreamingTurnRow` keeps strictly ONE live region.
 */
export const S2LiveStepList = memo(function S2LiveStepList({
  steps,
  notice = null,
  isStreaming = false,
  compact = false,
}: {
  steps: readonly S2LiveToolStep[];
  notice?: S2RuntimeNotice | null;
  isStreaming?: boolean;
  compact?: boolean;
}) {
  const reducedMotion = useSilanReducedMotion();
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [openCallIds, setOpenCallIds] = useState<Set<string>>(() => new Set());

  const hasRunning = steps.some((step) => step.status === "running");

  useEffect(() => {
    if (!hasRunning) return;
    setNowMs(Date.now());
    const intervalMs = reducedMotion ? 1000 : 250;
    const id = globalThis.setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => globalThis.clearInterval(id);
  }, [hasRunning, reducedMotion]);

  if (steps.length === 0 && !notice) return null;

  const toggleOutput = (callId: string) => {
    setOpenCallIds((prev) => {
      const next = new Set(prev);
      if (next.has(callId)) next.delete(callId);
      else next.add(callId);
      return next;
    });
  };

  return (
    <div
      className={cn(
        "flex flex-col gap-1.5",
        !compact && "mat-card-subtle rounded-card border border-line bg-canvas px-3 py-2",
      )}
    >
      {notice && (
        <div className="flex items-center justify-between gap-2 rounded-row border border-line-soft bg-surface px-2.5 py-1.5 text-meta text-ink-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <Pulse
              size={12.5}
              className={cn("shrink-0 text-accent", isStreaming && !reducedMotion && "animate-pulse")}
            />
            <span className="shrink-0 font-medium text-ink">{formatRuntimeNoticeLabel(notice.kind)}</span>
            {notice.detail && (
              <span className="truncate text-ink-3">{redactAllSecrets(notice.detail).cleaned}</span>
            )}
          </div>
          {notice.attempt !== undefined && (
            <span className="shrink-0 font-mono text-micro text-ink-3 tabular-nums">
              {notice.maxAttempts !== undefined ? `${notice.attempt}/${notice.maxAttempts}` : `第 ${notice.attempt} 次`}
            </span>
          )}
        </div>
      )}

      {steps.length > 0 && (
        <ol className="flex flex-col gap-1.5">
          {steps.map((step, idx) => {
            const statusInfo = describeS2Status(step.status);
            const rawElapsed =
              step.durationMs !== undefined
                ? step.durationMs
                : step.status === "running"
                  ? Math.max(0, nowMs - step.startedAtMs)
                  : step.endedAtMs !== undefined
                    ? Math.max(0, step.endedAtMs - step.startedAtMs)
                    : undefined;
            const durationText = formatStepDuration(rawElapsed);
            const safePreview = step.outputPreview ? redactAllSecrets(step.outputPreview).cleaned : "";
            const hasPreview = safePreview.length > 0;
            const isOpen = openCallIds.has(step.callId);

            return (
              <li
                key={step.callId}
                className={cn(
                  "flex flex-col gap-1 rounded-row border bg-surface px-2.5 py-1.5 text-meta transition-colors",
                  step.status === "running"
                    ? "border-line-accent"
                    : step.status === "error"
                      ? "border-line-danger"
                      : "border-line-soft",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {step.status === "running" ? (
                      <span
                        aria-hidden
                        className={cn(
                          "size-2 shrink-0 rounded-full bg-accent",
                          !reducedMotion && "animate-pulse",
                        )}
                      />
                    ) : step.status === "done" ? (
                      <CheckCircle size={13} className="shrink-0 text-green" />
                    ) : (
                      <WarningCircle size={13} className="shrink-0 text-red" />
                    )}
                    <span className="font-mono text-micro text-ink-4 tabular-nums">
                      {(step.stepIndex ?? idx) + 1}.
                    </span>
                    <span className="truncate text-ink">{resolveStepTitle(step.toolName)}</span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {durationText && (
                      <span className="font-mono text-micro text-ink-3 tabular-nums">{durationText}</span>
                    )}
                    <Badge tone={statusInfo.tone}>{statusInfo.label}</Badge>
                    {hasPreview && (
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() => toggleOutput(step.callId)}
                        className="inline-flex items-center gap-1 rounded-control px-1.5 py-0.5 text-micro text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                      >
                        <CodeBlock size={11} />
                        <span>{isOpen ? "收起输出" : "实时输出"}</span>
                        {isOpen ? <CaretDown size={10} /> : <CaretRight size={10} />}
                      </button>
                    )}
                  </div>
                </div>

                {hasPreview && isOpen && (
                  <pre className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-control bg-inset px-2 py-1.5 font-mono text-micro text-ink-2">
                    {safePreview}
                  </pre>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
});
