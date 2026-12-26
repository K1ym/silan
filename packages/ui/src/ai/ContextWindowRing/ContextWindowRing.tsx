import type { ButtonHTMLAttributes, Ref } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../../components/coss/tooltip.tsx";
import { cn } from "../../lib/utils.ts";

export interface ContextWindowRingProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  ref?: Ref<HTMLButtonElement>;
  /** Percentage of context window consumed (0..100). */
  percent: number;
  /** Optional human-readable token summary shown in hover tooltip (e.g. "42k / 128k"). */
  usageLabel?: string;
  /** Explicitly show compact numeric percent beside the ring (defaults to false; auto-shown at >= 75%). */
  showPercent?: boolean;
  /** Ring pixel size (default 16, matching Claude Code bare ring). */
  size?: number;
}

export function ContextWindowRing({
  ref,
  percent,
  usageLabel,
  showPercent = false,
  size = 16,
  className,
  type = "button",
  ...rest
}: ContextWindowRingProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const strokeWidth = 1.8;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (clamped / 100) * circumference;

  const isWarn = clamped >= 75;
  const shouldShowPercent = showPercent || isWarn;

  const toneClass =
    clamped >= 90
      ? "text-destructive-foreground"
      : isWarn
        ? "text-warning-foreground"
        : "text-foreground/75";

  const summaryText = `上下文占用 ${clamped}%${usageLabel ? ` · ${usageLabel}` : ""}`;

  const buttonNode = (
    <button
      ref={ref}
      type={type}
      data-slot="context-window-ring"
      data-percent={clamped}
      data-warn={isWarn ? "true" : "false"}
      aria-label={rest["aria-label"] ?? summaryText}
      className={cn(
        "inline-flex h-7 cursor-pointer items-center justify-center gap-1.5 rounded-md px-1.5 text-xs font-normal text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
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
          className="text-muted-foreground/25"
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
      {shouldShowPercent ? (
        <span
          className={cn(
            "font-mono text-[11px] tabular-nums",
            clamped >= 90
              ? "text-destructive-foreground"
              : isWarn
                ? "text-warning-foreground"
                : "text-muted-foreground",
          )}
        >
          {clamped}%
        </span>
      ) : null}
    </button>
  );

  return (
    <TooltipProvider delay={150}>
      <Tooltip>
        <TooltipTrigger render={buttonNode} />
        <TooltipContent side="top">{summaryText}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
