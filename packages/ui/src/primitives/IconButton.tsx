import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "../lib/cn";

export type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  size?: "xs" | "sm" | "md" | "lg";
  shape?: "round" | "control";
  active?: boolean;
};

/**
 * Unified Silan IconButton primitive for toolbar, sheet headers, and floating chrome.
 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { size = "sm", shape = "round", active = false, className, type = "button", ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      data-silan-control="icon-button"
      data-size={size}
      className={cn(
        "inline-flex shrink-0 items-center justify-center transition-[background-color,color,transform] duration-fast enabled:active:scale-[0.94] disabled:opacity-40",
        shape === "round" ? "rounded-full" : "rounded-control",
        size === "xs" && "size-7",
        size === "sm" && "size-8 max-sm:min-h-10 max-sm:min-w-10",
        size === "md" && "size-9 max-sm:min-h-10 max-sm:min-w-10",
        size === "lg" && "size-10",
        active ? "bg-hover-2 text-ink" : "text-ink-3 hover:bg-hover hover:text-ink",
        className,
      )}
      {...props}
    />
  );
});
