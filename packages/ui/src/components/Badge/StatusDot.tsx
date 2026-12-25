import type { ReactNode } from "react";
import { type SemanticTone, cx } from "../../foundation/index.ts";
import { Icon } from "../Icon/Icon.tsx";
import styles from "./Badge.module.css";

export type LiveExecutionStatus = "thinking" | "working" | "waiting" | "done" | "error";

export interface StatusDotProps {
  /** Canonical 5-state live execution copy (voice-copy.md §2.2). */
  status?: LiveExecutionStatus;
  tone?: SemanticTone;
  pulse?: boolean;
  label?: ReactNode;
  showLabel?: boolean;
  "aria-label"?: string;
  className?: string;
}

const DEFAULT_STATUS_LABELS: Readonly<Record<LiveExecutionStatus, string>> = {
  thinking: "思考中",
  working: "处理中",
  waiting: "等待确认",
  done: "已完成",
  error: "未完成",
};

const DOT_TONE_CLASS: Readonly<Record<SemanticTone, string>> = {
  neutral: styles.dotNeutral,
  accent: styles.dotAccent,
  success: styles.dotSuccess,
  warning: styles.dotWarning,
  danger: styles.dotDanger,
};

export function StatusDot({
  status,
  tone = "neutral",
  pulse,
  label,
  showLabel = true,
  "aria-label": ariaLabel,
  className,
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

  const accessibleName = !showLabel ? (ariaLabel ?? (typeof effectiveLabel === "string" ? effectiveLabel : undefined)) : undefined;

  return (
    <span
      data-status={status}
      data-tone={effectiveTone}
      role={accessibleName ? "status" : undefined}
      aria-label={accessibleName}
      className={cx(
        styles.statusWrap,
        status === "done" && styles.statusDone,
        status === "error" && styles.statusError,
        status === "waiting" && styles.statusWaiting,
        className,
      )}
    >
      {status === "done" ? (
        <Icon name="check" size="xs" />
      ) : status === "error" ? (
        <Icon name="alert-circle" size="xs" />
      ) : (
        <span
          className={cx(styles.dot, DOT_TONE_CLASS[effectiveTone], shouldPulse && styles.pulse)}
          aria-hidden="true"
        />
      )}
      {showLabel && effectiveLabel ? <span>{effectiveLabel}</span> : null}
    </span>
  );
}
