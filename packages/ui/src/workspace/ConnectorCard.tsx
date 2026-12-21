import type { ReactNode } from "react";
import { cn } from "../lib/cn";
import type { SilanTone } from "../lib/types";

const STATUS_DOT_CLASS: Record<SilanTone, string> = {
  neutral: "bg-line-strong",
  accent: "bg-accent",
  green: "bg-green",
  amber: "bg-amber",
  red: "bg-red",
};

export interface ConnectorCardProps {
  title: string;
  subtitle?: ReactNode;
  subtitleMono?: boolean;
  statusLabel?: string;
  statusTone?: SilanTone;
  badge?: ReactNode;
  actions?: ReactNode;
  details?: ReactNode;
  className?: string;
}

/**
 * Pure composable external connector / MCP / execution node / paired device row shell.
 * Eliminates repeated status-dot + metadata + right-actions chrome across Settings & Studio.
 */
export function ConnectorCard({
  title,
  subtitle,
  subtitleMono = false,
  statusLabel,
  statusTone = "neutral",
  badge,
  actions,
  details,
  className,
}: ConnectorCardProps) {
  return (
    <div className={cn("py-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-base text-ink">
            <span className="truncate">{title}</span>
            {statusLabel && (
              <span className="inline-flex items-center gap-1.5 text-meta text-ink-3">
                <span aria-hidden className={cn("size-1.5 rounded-full", STATUS_DOT_CLASS[statusTone])} />
                <span>{statusLabel}</span>
              </span>
            )}
            {badge}
          </div>
          {subtitle && (
            <div
              className={cn(
                "mt-0.5 truncate text-meta text-ink-3",
                subtitleMono && "font-mono",
              )}
            >
              {subtitle}
            </div>
          )}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-1.5">{actions}</div>}
      </div>
      {details && (
        <div className="mt-2.5 ml-2 border-l border-line-strong pl-3 text-meta">
          {details}
        </div>
      )}
    </div>
  );
}
