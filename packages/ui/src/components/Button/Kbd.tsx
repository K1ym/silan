import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "../../lib/utils.ts";

export interface KbdProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  children: ReactNode;
}

function ReturnKeyGlyph() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-kbd-icon="corner-down-left"
    >
      <path d="M9 10 4 15l5 5" />
      <path d="M20 4v7a4 4 0 0 1-4 4H4" />
    </svg>
  );
}

export function Kbd({ ref, children, className, ...rest }: KbdProps) {
  const isReturnGlyph = typeof children === "string" && children.trim() === "↵";
  const isDecorative = rest["aria-hidden"] === true || rest["aria-hidden"] === "true";
  const ariaLabel =
    isReturnGlyph && !isDecorative && !rest["aria-label"] ? "回车" : rest["aria-label"];

  return (
    <kbd
      ref={ref}
      data-slot="kbd"
      className={cn(
        "pointer-events-none inline-flex h-5 min-w-5 select-none items-center justify-center gap-1 rounded-[6px] border border-border-strong/65 bg-surface-subtle/90 px-1.5 font-mono text-[11px] font-medium text-muted-foreground shadow-keycap-secondary [&_svg:not([class*='size-'])]:size-3",
        className,
      )}
      {...rest}
      aria-label={ariaLabel}
    >
      {isReturnGlyph ? <ReturnKeyGlyph /> : children}
    </kbd>
  );
}
