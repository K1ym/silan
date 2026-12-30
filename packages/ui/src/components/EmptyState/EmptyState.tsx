import type { ReactNode } from "react";
import { cn } from "../../lib/cn.ts";
import { Icon, type IconName } from "../Icon/Icon.tsx";

export interface EmptyStateProps {
  readonly icon?: IconName;
  readonly visual?: ReactNode;
  readonly title: string;
  readonly description?: string;
  readonly action?: ReactNode;
  readonly secondaryAction?: ReactNode;
  readonly compact?: boolean;
  readonly className?: string;
}

export function EmptyState({
  icon,
  visual,
  title,
  description,
  action,
  secondaryAction,
  compact = false,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center text-center mx-auto",
        compact ? "py-6 px-4 max-w-xs gap-2" : "py-12 px-6 max-w-sm gap-3",
        className,
      )}
    >
      {visual ? (
        <div className="flex items-center justify-center">{visual}</div>
      ) : icon ? (
        <div
          className={cn(
            "rounded-card bg-recessed text-ink-muted inline-flex items-center justify-center",
            compact ? "size-10" : "size-12",
          )}
        >
          <Icon name={icon} size={compact ? "md" : "lg"} />
        </div>
      ) : null}

      <div className="space-y-1">
        <h3
          className={cn(
            "font-semibold text-ink",
            compact ? "text-caption" : "text-ui",
          )}
        >
          {title}
        </h3>
        {description ? (
          <p
            className={cn(
              "text-ink-muted leading-relaxed",
              compact ? "text-micro" : "text-caption",
            )}
          >
            {description}
          </p>
        ) : null}
      </div>

      {action || secondaryAction ? (
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          {action}
          {secondaryAction}
        </div>
      ) : null}
    </div>
  );
}
