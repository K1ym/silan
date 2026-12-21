import type { ReactNode } from "react";
import { X } from "../icons";
import { cn } from "../lib/cn";
import type { SilanTone } from "../lib/types";

export type TokenTagProps = {
  children: ReactNode;
  tone?: SilanTone;
  mono?: boolean;
  leadingIcon?: ReactNode;
  onRemove?: () => void;
  removeLabel?: string;
  size?: "xs" | "sm";
  className?: string;
};

/**
 * Calm metadata/token pill tag supporting optional leading icon, monospace weight 400, and dismiss action.
 */
export function TokenTag({
  children,
  tone = "neutral",
  mono = false,
  leadingIcon,
  onRemove,
  removeLabel = "移除",
  size = "sm",
  className,
}: TokenTagProps) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full shrink-0 items-center gap-1 rounded-full border leading-none transition-colors duration-fast",
        size === "xs" ? "h-5 px-2 text-micro" : "h-6 px-2.5 text-meta",
        mono && "font-mono font-normal tabular-nums",
        tone === "neutral" && "border-line bg-canvas text-ink-2",
        tone === "accent" && "border-line-accent bg-accent-tint text-accent-ink",
        tone === "green" && "border-line bg-green-tint text-green",
        tone === "amber" && "border-line-amber bg-amber-tint text-amber",
        tone === "red" && "border-line-danger bg-red-tint text-red",
        className,
      )}
    >
      {leadingIcon && (
        <span aria-hidden="true" className="inline-flex shrink-0 items-center">
          {leadingIcon}
        </span>
      )}
      <span className="min-w-0 truncate">{children}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={removeLabel}
          onClick={onRemove}
          className="-mr-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors duration-fast hover:bg-hover hover:text-ink"
        >
          <X size={10.5} />
        </button>
      )}
    </span>
  );
}
