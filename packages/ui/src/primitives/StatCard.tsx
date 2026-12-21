import type { ReactNode } from "react";
import { cn } from "../lib/cn";
import type { SilanTone } from "../lib/types";
import { AnimatedNumber } from "./AnimatedNumber";
import { Badge } from "./Badge";

export type StatCardProps = {
  label: string;
  value: string | number;
  animated?: boolean;
  formatValue?: (n: number) => string;
  delta?: string;
  deltaTone?: SilanTone;
  hint?: string;
  icon?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
};

export type MetricStripProps = {
  items: readonly StatCardProps[];
  columns?: 2 | 3 | 4;
  compact?: boolean;
  className?: string;
};

/**
 * Porcelain hairline metric card powered by Outfit `font-display tabular-nums`
 * and optional `AnimatedNumber` spring interpolation for A2UI / telemetry surfaces.
 */
export function StatCard({
  label,
  value,
  animated = false,
  formatValue,
  delta,
  deltaTone = "neutral",
  hint,
  icon,
  action,
  compact = false,
  className,
}: StatCardProps) {
  const renderedValue =
    animated && typeof value === "number" ? (
      <AnimatedNumber value={value} format={formatValue} />
    ) : typeof value === "number" && formatValue ? (
      formatValue(value)
    ) : (
      value
    );

  return (
    <div
      data-silan-control="stat-card"
      className={cn(
        "flex min-w-0 flex-col justify-between rounded-card border border-line bg-surface",
        compact ? "gap-1.5 p-3" : "gap-2 p-4",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {icon !== undefined && icon !== null && (
            <span aria-hidden="true" className="inline-flex shrink-0 items-center text-ink-3">
              {icon}
            </span>
          )}
          <span className="min-w-0 truncate text-meta leading-ui text-ink-3">{label}</span>
        </div>
        {action !== undefined && action !== null && (
          <div className="shrink-0">{action}</div>
        )}
      </div>

      <div className="flex flex-wrap items-baseline gap-2">
        <div
          className={cn(
            "min-w-0 font-display font-title leading-display tracking-display text-ink tabular-nums",
            compact ? "text-title" : "text-heading",
          )}
        >
          {renderedValue}
        </div>
        {delta !== undefined && delta !== "" && (
          <Badge tone={deltaTone} pill className="tabular-nums">
            {delta}
          </Badge>
        )}
      </div>

      {hint !== undefined && hint !== "" && (
        <p className="min-w-0 truncate text-micro leading-ui text-ink-3">{hint}</p>
      )}
    </div>
  );
}

/**
 * Responsive horizontal strip of declarative `StatCard` metrics for A2UI surfaces.
 */
export function MetricStrip({
  items,
  columns,
  compact,
  className,
}: MetricStripProps) {
  if (items.length === 0) return null;

  const resolvedColumns = columns ?? (items.length <= 2 ? 2 : items.length === 3 ? 3 : 4);

  return (
    <div
      data-silan-control="metric-strip"
      className={cn(
        "grid gap-3",
        resolvedColumns === 2 && "grid-cols-1 sm:grid-cols-2",
        resolvedColumns === 3 && "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3",
        resolvedColumns === 4 && "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4",
        className,
      )}
    >
      {items.map((item, idx) => (
        <StatCard
          key={`${item.label}-${idx}`}
          {...item}
          compact={item.compact ?? compact}
        />
      ))}
    </div>
  );
}
