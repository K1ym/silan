import type { ReactNode } from "react";
import { Progress as BaseProgress } from "@base-ui/react/progress";
import { cn } from "../lib/cn";
import type { SilanTone } from "../lib/types";

export type ProgressSize = "xs" | "sm" | "md";

export type ProgressProps = {
  value: number | null;
  max?: number;
  min?: number;
  label?: ReactNode;
  showValue?: boolean;
  tone?: SilanTone;
  size?: ProgressSize;
  format?: Intl.NumberFormatOptions;
  ariaLabel?: string;
  className?: string;
};

const TRACK_SIZE_CLASS: Record<ProgressSize, string> = {
  xs: "h-1",
  sm: "h-1.5",
  md: "h-2.5",
};

const INDICATOR_TONE_CLASS: Record<SilanTone, string> = {
  accent: "bg-accent",
  neutral: "bg-ink-2",
  green: "bg-green",
  amber: "bg-amber",
  red: "bg-red",
};

/**
 * Headless `@base-ui/react/progress` bar with semantic porcelain tones,
 * accessible label/value readout, and indeterminate (`value={null}`) support.
 */
export function Progress({
  value,
  max = 100,
  min = 0,
  label,
  showValue = false,
  tone = "accent",
  size = "sm",
  format,
  ariaLabel,
  className,
}: ProgressProps) {
  const safeValue = value === null || !Number.isFinite(value) ? null : value;
  const hasHeader = label !== undefined || showValue;

  return (
    <BaseProgress.Root
      value={safeValue}
      min={min}
      max={max}
      format={format}
      aria-label={label === undefined ? ariaLabel : undefined}
      data-silan-control="progress"
      data-tone={tone}
      className={cn("flex w-full flex-col", className)}
    >
      {hasHeader && (
        <div className="mb-1.5 flex items-baseline justify-between gap-2">
          {label !== undefined ? (
            <BaseProgress.Label className="min-w-0 truncate text-meta font-medium leading-ui text-ink-2">
              {label}
            </BaseProgress.Label>
          ) : (
            <span />
          )}
          {showValue && (
            <BaseProgress.Value className="shrink-0 font-mono font-normal text-micro leading-none text-ink-3 tabular-nums">
              {(formatted, raw) => (raw === null ? "…" : formatted)}
            </BaseProgress.Value>
          )}
        </div>
      )}
      <BaseProgress.Track
        className={cn(
          "relative w-full overflow-hidden rounded-full bg-inset",
          TRACK_SIZE_CLASS[size],
        )}
      >
        <BaseProgress.Indicator
          className={cn(
            "h-full rounded-full transition-[width] duration-base ease-out",
            "data-[indeterminate]:mx-auto data-[indeterminate]:w-2/5 data-[indeterminate]:animate-pulse motion-reduce:animate-none",
            INDICATOR_TONE_CLASS[tone],
          )}
        />
      </BaseProgress.Track>
    </BaseProgress.Root>
  );
}
