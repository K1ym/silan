import { forwardRef, type HTMLAttributes, type ReactNode } from "react";
import { cn } from "../lib/cn";
import { IconButton, type IconButtonProps } from "./IconButton";
import { Tooltip, type SilanTooltipProps } from "./Tooltip";

export type ActionIconProps = IconButtonProps & {
  icon?: ReactNode;
  tooltip?: ReactNode;
  tooltipSide?: SilanTooltipProps["side"];
  tooltipDelay?: number;
  loading?: boolean;
  variant?: "quiet" | "porcelain" | "filled";
};

/**
 * Compact Lobe-grade ActionIcon composing Silan `IconButton` + optional Base UI `Tooltip` + `loading` state.
 */
export const ActionIcon = forwardRef<HTMLButtonElement, ActionIconProps>(function ActionIcon(
  {
    icon,
    children,
    tooltip,
    tooltipSide = "bottom",
    tooltipDelay = 320,
    loading = false,
    variant = "quiet",
    shape = "control",
    disabled,
    className,
    "aria-label": ariaLabel,
    ...props
  },
  ref,
) {
  const resolvedLabel = ariaLabel ?? (typeof tooltip === "string" ? tooltip : undefined);
  const button = (
    <IconButton
      ref={ref}
      shape={shape}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      aria-label={resolvedLabel}
      className={cn(
        variant === "porcelain" && "border border-line bg-surface shadow-hairline hover:bg-inset",
        variant === "filled" && "bg-inset hover:bg-hover-2",
        className,
      )}
      {...props}
    >
      {loading ? (
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          className="size-3.5 shrink-0 animate-spin"
        >
          <circle cx="12" cy="12" r="9" className="opacity-25" />
          <path d="M21 12a9 9 0 0 0-9-9" strokeLinecap="round" />
        </svg>
      ) : (
        (icon ?? children)
      )}
    </IconButton>
  );

  if (!tooltip || disabled) return button;
  return (
    <Tooltip content={tooltip} side={tooltipSide} delay={tooltipDelay}>
      {button}
    </Tooltip>
  );
});

export type ActionIconGroupProps = HTMLAttributes<HTMLDivElement> & {
  variant?: "porcelain" | "glass" | "inset";
  orientation?: "horizontal" | "vertical";
  children: ReactNode;
};

/**
 * Porcelain toolbar pill wrapper grouping related `ActionIcon` controls.
 */
export function ActionIconGroup({
  variant = "porcelain",
  orientation = "horizontal",
  role = "toolbar",
  className,
  children,
  ...props
}: ActionIconGroupProps) {
  return (
    <div
      role={role}
      aria-orientation={orientation}
      className={cn(
        "inline-flex w-fit items-center gap-0.5 rounded-row p-0.5",
        orientation === "vertical" && "flex-col",
        variant === "porcelain" && "border border-line bg-canvas shadow-hairline",
        variant === "glass" && "mat-glass-chrome",
        variant === "inset" && "bg-inset",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
