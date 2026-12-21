import { useEffect, useRef, useState } from "react";
import { Check, Copy, Warning } from "../icons";
import { cn } from "../lib/cn";
import { copyText } from "../lib/copyText";

type CopyState = "idle" | "copied" | "failed";

export type CopyButtonProps = {
  text: string;
  label?: string;
  copiedLabel?: string;
  failedLabel?: string;
  ariaLabel?: string;
  iconOnly?: boolean;
  size?: "xs" | "sm";
  resetDelayMs?: number;
  disabled?: boolean;
  onCopied?: (ok: boolean) => void;
  className?: string;
};

/**
 * LAN-safe fixed-width CopyButton with zero-jitter truthful `"复制" -> "已复制" / "复制失败"` feedback.
 */
export function CopyButton({
  text,
  label = "复制",
  copiedLabel = "已复制",
  failedLabel = "复制失败",
  ariaLabel,
  iconOnly = false,
  size = "xs",
  resetDelayMs = 1500,
  disabled = false,
  onCopied,
  className,
}: CopyButtonProps) {
  const [state, setState] = useState<CopyState>("idle");
  const timerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) globalThis.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = () => {
    if (disabled) return;
    void copyText(text)
      .catch(() => false)
      .then((ok) => {
        if (timerRef.current !== null) globalThis.clearTimeout(timerRef.current);
        setState(ok ? "copied" : "failed");
        onCopied?.(ok);
        timerRef.current = globalThis.setTimeout(() => {
          timerRef.current = null;
          setState("idle");
        }, resetDelayMs);
      });
  };

  const iconSize = size === "xs" ? 12 : 13.5;
  const textLabel = state === "copied" ? copiedLabel : state === "failed" ? failedLabel : label;

  return (
    <button
      type="button"
      disabled={disabled || !text}
      aria-label={ariaLabel ?? textLabel}
      data-copy-state={state}
      data-silan-control={iconOnly ? "icon-button" : undefined}
      data-size={iconOnly ? size : undefined}
      onClick={handleCopy}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center gap-1 rounded-control text-meta leading-none text-ink-3 transition-colors duration-fast hover:bg-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45",
        iconOnly
          ? size === "xs"
            ? "size-7"
            : "size-8 max-sm:min-h-10 max-sm:min-w-10"
          : size === "xs"
            ? "h-6 w-17 px-1.5"
            : "h-7 w-19 px-2 max-sm:min-h-10",
        className,
      )}
    >
      {state === "copied" ? (
        <Check size={iconSize} weight="bold" className="shrink-0 text-green" />
      ) : state === "failed" ? (
        <Warning size={iconSize} className="shrink-0 text-red" />
      ) : (
        <Copy size={iconSize} className="shrink-0" />
      )}
      {!iconOnly && (
        <span className={cn("truncate", state === "failed" && "text-red")}>
          {textLabel}
        </span>
      )}
    </button>
  );
}
