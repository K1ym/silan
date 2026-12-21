import { memo, useMemo } from "react";
import { ExecutionStepList, formatRuntimeNoticeLabel, type ExecutionNoticeItem, type ExecutionStepItem } from "@silan/ui/ai";
import { describeS2Status, formatS2ToolLabel, isS2ToolName } from "@/lib/s2TimelineSummary";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { S2LiveToolStep, S2RuntimeNotice } from "@/lib/v055Contracts";
import { resolveToolDisplayName } from "@/ui/ai/ToolChips";

export { formatRuntimeNoticeLabel };

function resolveStepTitle(toolName: string): string {
  return isS2ToolName(toolName) ? formatS2ToolLabel(toolName) : resolveToolDisplayName(toolName);
}

/** Thin domain adapter mapping S2 live steps & notices -> pure `@silan/ui/ai` `ExecutionStepList`. */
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
  const mappedSteps = useMemo<ExecutionStepItem[]>(
    () =>
      steps.map((step) => {
        const statusInfo = describeS2Status(step.status);
        return {
          id: step.callId,
          stepIndex: step.stepIndex,
          title: resolveStepTitle(step.toolName),
          status: step.status === "running" ? "running" : step.status === "done" ? "done" : "error",
          statusLabel: statusInfo.label,
          statusTone: statusInfo.tone,
          startedAtMs: step.startedAtMs,
          endedAtMs: step.endedAtMs,
          durationMs: step.durationMs,
          outputPreview: step.outputPreview,
        };
      }),
    [steps],
  );

  const mappedNotice = useMemo<ExecutionNoticeItem | null>(
    () =>
      notice
        ? {
            label: formatRuntimeNoticeLabel(notice.kind),
            detail: notice.detail,
            attempt: notice.attempt,
            maxAttempts: notice.maxAttempts,
          }
        : null,
    [notice],
  );

  return (
    <ExecutionStepList
      steps={mappedSteps}
      notice={mappedNotice}
      isStreaming={isStreaming}
      compact={compact}
      redactor={redactAllSecrets}
    />
  );
});
