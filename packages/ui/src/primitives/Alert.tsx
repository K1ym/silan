import { useState, type ReactNode } from "react";
import { CheckCircle, Info, Warning, WarningCircle, X } from "../icons";
import { cn } from "../lib/cn";

export type AlertTone = "info" | "accent" | "amber" | "danger" | "green";

export type AlertProps = {
  tone?: AlertTone;
  title?: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  dismissible?: boolean;
  dismissLabel?: string;
  onDismiss?: () => void;
  compact?: boolean;
  className?: string;
};

const TONE_SURFACE: Record<AlertTone, string> = {
  info: "border-line bg-canvas",
  accent: "border-line-accent bg-accent-tint",
  amber: "border-line-amber bg-amber-tint",
  danger: "border-line-danger bg-red-tint",
  green: "border-line bg-green-tint",
};

const TONE_RAIL: Record<AlertTone, string> = {
  info: "bg-ink-3",
  accent: "bg-accent",
  amber: "bg-amber",
  danger: "bg-red",
  green: "bg-green",
};

const TONE_ICON_COLOR: Record<AlertTone, string> = {
  info: "text-ink-2",
  accent: "text-accent-ink",
  amber: "text-amber",
  danger: "text-red",
  green: "text-green",
};

function renderDefaultIcon(tone: AlertTone, size: number): ReactNode {
  switch (tone) {
    case "green":
      return <CheckCircle size={size} aria-hidden="true" />;
    case "amber":
      return <Warning size={size} aria-hidden="true" />;
    case "danger":
      return <WarningCircle size={size} aria-hidden="true" />;
    case "accent":
    case "info":
      return <Info size={size} aria-hidden="true" />;
  }
}

/**
 * Restrained porcelain hairline/tint inline alert banner with subtle left indicator rail.
 */
export function Alert({
  tone = "info",
  title,
  description,
  children,
  action,
  icon,
  dismissible = false,
  dismissLabel = "关闭提示",
  onDismiss,
  compact = false,
  className,
}: AlertProps) {
  const [dismissed, setDismissed] = useState(false);

  if (dismissed) return null;

  const iconSize = compact ? 15 : 16;
  const resolvedIcon = icon === undefined ? renderDefaultIcon(tone, iconSize) : icon;

  const handleDismiss = () => {
    setDismissed(true);
    onDismiss?.();
  };

  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      data-silan-control="alert"
      data-tone={tone}
      className={cn(
        "relative flex items-start gap-2.5 overflow-hidden rounded-card border text-ink",
        compact ? "py-2 pl-3 pr-2.5" : "py-3 pl-3.5 pr-3",
        TONE_SURFACE[tone],
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn("pointer-events-none absolute inset-y-0 left-0 w-0.5", TONE_RAIL[tone])}
      />
      {resolvedIcon !== null && (
        <span
          aria-hidden="true"
          className={cn("mt-0.5 inline-flex shrink-0 items-center", TONE_ICON_COLOR[tone])}
        >
          {resolvedIcon}
        </span>
      )}
      <div className="min-w-0 flex-1">
        {title !== undefined && title !== null && (
          <div className="text-ui font-medium leading-heading text-ink">{title}</div>
        )}
        {description !== undefined && description !== null && (
          <div className={cn("text-meta leading-ui text-ink-2", title ? "mt-0.5" : undefined)}>
            {description}
          </div>
        )}
        {children !== undefined && children !== null && (
          <div
            className={cn(
              "text-meta leading-ui text-ink-2",
              title || description ? "mt-1.5" : undefined,
            )}
          >
            {children}
          </div>
        )}
      </div>
      {(action || dismissible) && (
        <div className="flex shrink-0 items-center gap-1.5">
          {action}
          {dismissible && (
            <button
              type="button"
              aria-label={dismissLabel}
              onClick={handleDismiss}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-control text-ink-3 outline-none transition-colors duration-fast hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring-accent"
            >
              <X size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
