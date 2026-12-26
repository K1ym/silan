import type { HTMLAttributes, ReactNode, Ref } from "react";
import { type SemanticTone } from "../../foundation/index.ts";
import { cn } from "../../lib/utils.ts";
import { Icon } from "../Icon/Icon.tsx";

export type LiveExecutionStatus = "thinking" | "working" | "waiting" | "done" | "error";

export interface StatusDotProps extends HTMLAttributes<HTMLSpanElement> {
  ref?: Ref<HTMLSpanElement>;
  status?: LiveExecutionStatus;
  tone?: SemanticTone;
  pulse?: boolean;
  label?: ReactNode;
  showLabel?: boolean;
}

const DEFAULT_STATUS_LABELS: Readonly<Record<LiveExecutionStatus, string>> = {
  thinking: "思考中",
  working: "处理中",
  waiting: "等待确认",
  done: "已完成",
  error: "未完成",
};

const DOT_TONE_CLASS: Readonly<Record<SemanticTone, string>> = {
  neutral: "bg-muted-foreground",
  accent: "bg-brand",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
};

export function StatusDot({
  ref,
  status,
  tone = "neutral",
  pulse,
  label,
  showLabel = true,
  "aria-label": ariaLabel,
  role: roleProp,
  className,
  ...rest
}: StatusDotProps) {
  const effectiveLabel = label ?? (status ? DEFAULT_STATUS_LABELS[status] : undefined);
  const shouldPulse = pulse ?? (status === "thinking" || status === "working");
  const effectiveTone: SemanticTone =
    status === "thinking" || status === "working"
      ? "accent"
      : status === "waiting"
        ? "warning"
        : status === "done"
          ? "success"
          : status === "error"
            ? "danger"
            : tone;

  const accessibleName = !showLabel ? (ariaLabel ?? (typeof effectiveLabel === "string" ? effectiveLabel : undefined)) : ariaLabel;

  return (
    <span
      ref={ref}
      data-status={status}
      data-tone={effectiveTone}
      role={roleProp ?? (!showLabel && accessibleName ? "status" : undefined)}
      aria-label={accessibleName}
      className={cn(
        "inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground",
        status === "done" && "text-success-foreground",
        status === "error" && "text-destructive-foreground",
        status === "waiting" && "text-warning-foreground",
        className,
      )}
      {...rest}
    >
      {status === "done" ? (
        <Icon name="check" size="xs" />
      ) : status === "error" ? (
        <Icon name="alert-circle" size="xs" />
      ) : (
        <span
          className={cn(
            "inline-block size-1.5 shrink-0 rounded-full",
            DOT_TONE_CLASS[effectiveTone],
            shouldPulse && "animate-pulse",
          )}
          aria-hidden="true"
        />
      )}
      {showLabel && effectiveLabel ? <span>{effectiveLabel}</span> : null}
    </span>
  );
}
