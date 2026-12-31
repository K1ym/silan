import type { ReactNode } from "react";
import { Glass, KonstaProvider } from "konsta/react";
import { cn } from "../../lib/cn.ts";
import { useIsDarkTheme } from "../../lib/useIsDarkTheme.ts";

export interface MobileGlassButtonProps {
  readonly ariaLabel: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly className?: string;
}

/**
 * Genuine Konsta UI v5.6 iOS 26 circular Liquid Glass button for floating mobile chrome.
 */
export function MobileGlassButton({
  ariaLabel,
  onClick,
  children,
  className,
}: MobileGlassButtonProps) {
  const isDark = useIsDarkTheme();

  return (
    <KonstaProvider theme="ios" dark={isDark}>
      <Glass
        className={cn(
          "size-10 rounded-pill inline-flex items-center justify-center transition-colors",
          className,
        )}
      >
        <button
          type="button"
          aria-label={ariaLabel}
          onClick={onClick}
          className="h-full w-full rounded-pill inline-flex items-center justify-center text-ink cursor-pointer"
        >
          {children}
        </button>
      </Glass>
    </KonstaProvider>
  );
}
