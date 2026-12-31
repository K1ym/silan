import type { ReactNode } from "react";
import { cn } from "../../lib/cn.ts";

export interface MobileGlassButtonProps {
  readonly ariaLabel: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly className?: string;
}

/**
 * Crisp solid circular control button for floating mobile chrome (zero muddy multi-shadow faux-glass).
 */
export function MobileGlassButton({
  ariaLabel,
  onClick,
  children,
  className,
}: MobileGlassButtonProps) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={onClick}
      className={cn(
        "w-10 h-10 min-w-[40px] min-h-[40px] rounded-pill bg-surface text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer",
        className,
      )}
      style={{ boxShadow: "var(--shadow-island-dock)" }}
    >
      {children}
    </button>
  );
}
