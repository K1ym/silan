import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils.ts";

export type QuotaSegmentTone =
  | "primary"
  | "secondary"
  | "neutral"
  | "brand"
  | "success"
  | "warning"
  | "danger";

export interface QuotaSegment {
  readonly id: string;
  readonly label: string;
  readonly percent: number;
  readonly valueLabel?: string;
  readonly tone?: QuotaSegmentTone;
}

export interface QuotaMeterProps extends HTMLAttributes<HTMLDivElement> {
  label: string;
  usedLabel: string;
  totalLabel?: string;
  percent: number;
  segments?: readonly QuotaSegment[];
  hint?: string;
  showLegend?: boolean;
}

const TONE_BAR_CLASS: Readonly<Record<QuotaSegmentTone, string>> = {
  primary: "bg-foreground/85",
  secondary: "bg-foreground/45",
  neutral: "bg-foreground/20",
  brand: "bg-brand",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
};

export function QuotaMeter({
  label,
  usedLabel,
  totalLabel,
  percent,
  segments,
  hint,
  showLegend = true,
  className,
  ...rest
}: QuotaMeterProps) {
  const clamped = Math.max(0, Math.min(100, percent));
  const thresholdTone: QuotaSegmentTone =
    clamped >= 90 ? "danger" : clamped >= 75 ? "warning" : "primary";
  const statusHint =
    clamped >= 90 ? "已接近上限" : clamped >= 75 ? "用量偏高" : null;

  return (
    <div data-slot="quota-meter" className={cn("flex flex-col gap-2", className)} {...rest}>
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13.5px] font-medium text-foreground">{label}</span>
          {statusHint ? (
            <span
              className={cn(
                "shrink-0 text-[11px] font-medium",
                clamped >= 90 ? "text-destructive-foreground" : "text-warning-foreground",
              )}
            >
              {statusHint}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-baseline gap-1 font-mono text-xs tabular-nums">
          <span className="font-medium text-foreground">{usedLabel}</span>
          {totalLabel ? <span className="text-muted-foreground">/ {totalLabel}</span> : null}
        </div>
      </div>

      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(clamped)}
        className="flex h-2 w-full overflow-hidden rounded-full bg-muted gap-0.5"
      >
        {segments && segments.length > 0 ? (
          segments.map((seg) => (
            <div
              key={seg.id}
              title={`${seg.label}${seg.valueLabel ? ` · ${seg.valueLabel}` : ""}`}
              style={{ width: `${Math.max(0, Math.min(100, seg.percent))}%` }}
              className={cn(
                "h-full first:rounded-l-full last:rounded-r-full transition-[width] duration-300",
                TONE_BAR_CLASS[seg.tone ?? "primary"],
              )}
            />
          ))
        ) : (
          <div
            style={{ width: `${clamped}%` }}
            className={cn(
              "h-full rounded-full transition-[width] duration-300",
              TONE_BAR_CLASS[thresholdTone],
            )}
          />
        )}
      </div>

      {segments && segments.length > 0 && showLegend ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {segments.map((seg) => (
            <span key={seg.id} className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className={cn("size-2 rounded-full", TONE_BAR_CLASS[seg.tone ?? "primary"])}
              />
              <span>{seg.label}</span>
              {seg.valueLabel ? (
                <span className="font-mono text-[11px] tabular-nums text-foreground/80">
                  {seg.valueLabel}
                </span>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}

      {hint ? <p className="m-0 text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
