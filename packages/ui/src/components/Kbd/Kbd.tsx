import type { ReactNode } from "react";
import { cn } from "../../lib/cn.ts";

export interface KbdProps {
  readonly keys?: readonly string[];
  readonly children?: ReactNode;
  readonly className?: string;
}

export function Kbd({ keys, children, className }: KbdProps) {
  if (keys && keys.length > 0) {
    return (
      <span className={cn("inline-flex items-center gap-0.5 shrink-0 select-none", className)}>
        {keys.map((key, idx) => (
          <kbd
            key={`${key}-${idx}`}
            className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-xs border border-subtle bg-recessed font-mono text-micro leading-none text-ink-muted"
          >
            {key}
          </kbd>
        ))}
      </span>
    );
  }

  return (
    <kbd
      className={cn(
        "inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-xs border border-subtle bg-recessed font-mono text-micro leading-none text-ink-muted select-none shrink-0",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
