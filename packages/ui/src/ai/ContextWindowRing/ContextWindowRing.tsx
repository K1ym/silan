import type { ButtonHTMLAttributes, Ref } from "react";
import { cn } from "../../lib/utils.ts";

export interface ContextWindowRingProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  ref?: Ref<HTMLButtonElement>;
  /** Percentage of context window consumed (0..100). */
  percent: number;
  /** Optional human-readable token summary (e.g. "42k / 128k"). */
  usageLabel?: string;
  /** Render compact numeric label beside the SVG ring. */
  showPercent?: boolean;
  /** Ring pixel size (default 20). */
  size?: number;
}

export function ContextWindowRing({
  ref,
  percent,
  usageLabel,
  showPercent = true,
  size = 20,
  className,
  type = "button",
  ...rest
}: ContextWindowRingProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const strokeWidth = 2.4;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (clamped / 100) * circumference;

  const toneClass =
    clamped >= 90
      ? "text-destructive-foreground"
      : clamped >= 75
        ? "text-warning-foreground"
        : "text-brand";

  return (
    <button
      ref={ref}
      type={type}
      data-slot="context-window-ring"
      data-percent={clamped}
      data-warn={clamped >= 75 ? "true" : "false"}
      aria-label={
        rest["aria-label"] ??
        `上下文占用 ${clamped}%${usageLabel ? `（${usageLabel}）` : ""}`
      }
      className={cn(
        "inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border/80 bg-background px-2 py-1 text-xs font-medium text-foreground shadow-xs/5 transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      {...rest}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="-rotate-90 shrink-0"
        aria-hidden="true"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          className="text-muted-foreground/22"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className={cn("transition-[stroke-dashoffset] duration-200", toneClass)}
        />
      </svg>
      {showPercent ? (
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
          {clamped}%
        </span>
      ) : null}
      {usageLabel ? (
        <span className="hidden text-[11px] text-muted-foreground sm:inline">
          {usageLabel}
        </span>
      ) : null}
    </button>
  );
}
