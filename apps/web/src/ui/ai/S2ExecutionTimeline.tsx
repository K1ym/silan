import { memo, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ExecutionTimeline,
  formatRuntimeNoticeLabel,
  type ExecutionNoticeItem,
  type ExecutionStepItem,
  type SettledTimelineCopy,
} from "@silan/ui/ai";
import { extractS2WakeRejected, resumeS2Fiber } from "@/api/s2Api";
import { queryKeys } from "@/lib/queryKeys";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { describeS2Status, formatHarnessLabel, formatS2ToolLabel, isS2ToolName, summarizeS2Trace } from "@/lib/s2TimelineSummary";
import type { S2ExecutionTrace, S2FiberResumeOutcome, S2WakeRejectedOutcome } from "@/lib/v05Contracts";
import type { S2LiveToolStep, S2RuntimeNotice } from "@/lib/v055Contracts";
import type { AgentToolCall } from "@/types/domain";
import { resolveToolDisplayName } from "@/ui/ai/ToolChips";

export function describeTimelineResumeOutcome(
  res: S2FiberResumeOutcome,
  note = "",
): SettledTimelineCopy & { toast: string } {
  const suffix = note ? `：${note}` : "";
  if (res.status === "committed" || res.status === "confirmed") return { status: "completed", text: `已按指示继续执行${suffix}`, toast: "已按指示继续执行" };
  if (res.status === "rejected") return { status: "rejected", text: `已按插话暂停并中止本轮改动${suffix}`, toast: "已按插话暂停并中止本轮改动" };
  if (res.status === "compensation_incomplete") return { status: "failed", text: `补偿未完成，请核查文件状态${res.error ? `：${res.error}` : ""}`, toast: "补偿未完成，请核查文件状态" };
  if (res.status === "rolled_back") return { status: "failed", text: `执行回滚，未提交改动${res.error ? `：${res.error}` : ""}`, toast: "执行回滚，未提交改动" };
  return { status: "failed", text: `执行未完成${suffix}`, toast: "执行未完成" };
}

function mapStepStatus(raw: string): ExecutionStepItem["status"] {
  if (raw === "running" || raw === "working") return "running";
  if (raw === "done" || raw === "completed" || raw === "ok") return "done";
  if (raw === "error" || raw === "failed" || raw === "blocked") return "error";
  return "waiting";
}

/** Connected S2 adapter wiring `resumeS2Fiber` + React Query invalidation to pure `@silan/ui/ai` `ExecutionTimeline`. */
export const S2ExecutionTimeline = memo(function S2ExecutionTimeline({
  trace = null, liveTools = [], liveSteps = [], runtimeNotice = null, isStreaming = false,
  harness = "s2", spaceId = null, suspendedFiberId = null, onNotify, onFiberResumed,
}: {
  trace?: S2ExecutionTrace | null; liveTools?: readonly AgentToolCall[]; liveSteps?: readonly S2LiveToolStep[];
  runtimeNotice?: S2RuntimeNotice | null; isStreaming?: boolean; harness?: string | null;
  spaceId?: string | null; suspendedFiberId?: string | null; onNotify?: (msg: string) => void; onFiberResumed?: () => void;
}) {
  const queryClient = useQueryClient();
  const [wakeRejected, setWakeRejected] = useState<S2WakeRejectedOutcome | null>(null);
  const [settled, setSettled] = useState<SettledTimelineCopy | null>(null);

  const steps = useMemo<ExecutionStepItem[]>(() => {
    if (trace?.toolCalls?.length) {
      return trace.toolCalls.map((tc) => {
        const st = describeS2Status(tc.status);
        return {
          id: tc.callId || `step-${tc.stepIndex}`, title: formatS2ToolLabel(tc.toolName),
          status: mapStepStatus(tc.status), statusLabel: st.label, statusTone: st.tone,
          durationMs: tc.durationMs, isSandbox: tc.toolName === "sandbox_compute",
        };
      });
    }
    return liveTools.map((tc, idx) => {
      const st = describeS2Status(tc.status);
      return {
        id: tc.id ?? `${tc.name}-${idx}`, title: formatS2ToolLabel(tc.name),
        status: mapStepStatus(tc.status), statusLabel: st.label, statusTone: st.tone,
        outputPreview: tc.resultPreview, isSandbox: tc.name === "sandbox_compute" || Boolean(tc.resultPreview),
      };
    });
  }, [trace, liveTools]);

  const mappedLiveSteps = useMemo<ExecutionStepItem[]>(() =>
    liveSteps.map((s) => {
      const st = describeS2Status(s.status);
      return {
        id: s.callId, stepIndex: s.stepIndex,
        title: isS2ToolName(s.toolName) ? formatS2ToolLabel(s.toolName) : resolveToolDisplayName(s.toolName),
        status: mapStepStatus(s.status), statusLabel: st.label, statusTone: st.tone,
        startedAtMs: s.startedAtMs, endedAtMs: s.endedAtMs, durationMs: s.durationMs, outputPreview: s.outputPreview,
      };
    }), [liveSteps]);

  const mappedNotice = useMemo<ExecutionNoticeItem | null>(
    () => runtimeNotice ? { label: formatRuntimeNoticeLabel(runtimeNotice.kind), detail: runtimeNotice.detail, attempt: runtimeNotice.attempt, maxAttempts: runtimeNotice.maxAttempts } : null,
    [runtimeNotice],
  );

  const fiberId = suspendedFiberId ?? trace?.suspendedFiberId ?? null;
  const rawStatus = settled ? settled.status : fiberId ? "suspended" : isStreaming ? "running"
    : steps.some((s) => s.status === "error") ? "failed" : "completed";
  const statusInfo = describeS2Status(rawStatus);
  const summaryTools = liveTools.length > 0 ? liveTools : liveSteps.map((s) => ({ name: s.toolName }));
  const summaryLine = summarizeS2Trace(trace, summaryTools);

  const handleInterject = async (approved: boolean, note: string) => {
    if (!spaceId || !fiberId) return;
    setWakeRejected(null);
    try {
      const res = await resumeS2Fiber(spaceId, fiberId, { approved, reason: note || (approved ? undefined : "用户暂停并插话调整方向") });
      const next = describeTimelineResumeOutcome(res, note);
      setSettled({ status: next.status, text: next.text });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.s2Batches(spaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.spaceSnapshot(spaceId) }),
      ]);
      onNotify?.(next.toast);
      onFiberResumed?.();
      return { status: next.status, text: next.text };
    } catch (err) {
      const rej = extractS2WakeRejected(err);
      if (rej) { setWakeRejected(rej); onNotify?.("该暂停点已过期或已被处理，无需重复操作"); }
      else onNotify?.(`操作失败：${err instanceof Error ? err.message : "未知错误"}`);
    }
  };

  return (
    <ExecutionTimeline
      summaryLine={summaryLine}
      statusLabel={statusInfo.label}
      statusTone={statusInfo.tone}
      harnessLabel={formatHarnessLabel(harness)}
      steps={steps}
      liveSteps={trace?.toolCalls?.length ? [] : mappedLiveSteps}
      notice={mappedNotice}
      isStreaming={isStreaming}
      canInterject={Boolean(fiberId && spaceId && !settled && !wakeRejected)}
      wakeRejectedCopy={wakeRejected ? `该等待确认点已失效或已处理（状态：${wakeRejected.wakeState}${wakeRejected.reason ? `，${wakeRejected.reason}` : ""}）。` : null}
      settledCopy={settled}
      redactor={redactAllSecrets}
      onInterject={handleInterject}
    />
  );
});
