import type { ReactNode } from "react";
import { SilanLogo, type SilanMotionState } from "../brand/SilanLogo";
import { cn } from "../lib/cn";

export type HeroStageSuggestion = {
  id: string;
  label: string;
  prompt: string;
  icon?: ReactNode;
};

export type HeroStageAction = {
  id: string;
  label: string;
  icon?: ReactNode;
  onClick: () => void;
  emphasize?: boolean;
};

export type HeroStageViewProps = {
  heading?: string;
  subtitle?: string;
  flowerState?: SilanMotionState;
  monogram?: string | null;
  emblem?: ReactNode;
  overlayOpen?: boolean;
  suggestions?: readonly HeroStageSuggestion[];
  onPickPrompt?: (prompt: string, suggestion?: HeroStageSuggestion) => void;
  actions?: readonly HeroStageAction[];
  footer?: ReactNode;
  className?: string;
  children?: ReactNode;
};

/**
 * Pure Props-only Porcelain Hero Stage:
 * - Official Canon C-B Frameless Liquid Glass Quarter Forget-Me-Not (52px)
 * - Clean Outfit / CJK editorial heading and optional subtitle
 * - Slot (`children`) for the Liquid Glass rimmed composer
 * - Optional contextual utility actions and starter suggestion chips (`onPickPrompt`)
 */
export function HeroStageView({
  heading = "此刻想理清什么？",
  subtitle,
  flowerState = "idle",
  monogram = null,
  emblem,
  overlayOpen = false,
  suggestions = [],
  onPickPrompt,
  actions = [],
  footer,
  className,
  children,
}: HeroStageViewProps) {
  const hasUtilityRow = suggestions.length > 0 || actions.length > 0 || Boolean(footer);

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col overflow-y-auto px-5", className)}>
      <div className="anim-fade-up mx-auto my-auto flex w-full max-w-[660px] flex-col items-center py-8 pb-16 md:pb-24">
        <div className="mb-7 flex flex-col items-center text-center">
          <div className="mb-3.5 flex items-center justify-center">
            {emblem ? (
              emblem
            ) : monogram ? (
              <div className="flex size-11 items-center justify-center rounded-drawer bg-surface font-display text-title font-heading text-ink shadow-card">
                {monogram}
              </div>
            ) : (
              <SilanLogo size={52} variant="quarter-glass" state={flowerState} />
            )}
          </div>

          <h1
            key={heading}
            className="anim-fade-up font-display text-display font-title tracking-display leading-display text-ink md:text-display-lg"
          >
            {heading}
          </h1>
          {subtitle && (
            <p className="mt-1.5 max-w-[480px] text-ui text-ink-3">{subtitle}</p>
          )}
        </div>

        <div className="w-full" style={{ viewTransitionName: "composer" }}>
          {children}
        </div>

        {hasUtilityRow && (
          <div
            aria-hidden={overlayOpen}
            className={cn(
              "mt-5 flex flex-wrap items-center justify-center gap-1.5 transition-opacity duration-fast",
              overlayOpen && "pointer-events-none opacity-0",
            )}
          >
            {actions.map((action) => (
              <button
                key={action.id}
                type="button"
                tabIndex={overlayOpen ? -1 : 0}
                onClick={action.onClick}
                className={cn(
                  "inline-flex h-8.5 items-center gap-1.5 rounded-full px-3 text-ui transition-colors hover:bg-hover hover:text-ink max-sm:min-h-10",
                  action.emphasize ? "text-ink-2" : "text-ink-3",
                )}
              >
                {action.icon}
                <span>{action.label}</span>
              </button>
            ))}

            {suggestions.map((suggestion) => (
              <button
                key={suggestion.id}
                type="button"
                tabIndex={overlayOpen ? -1 : 0}
                onClick={() => onPickPrompt?.(suggestion.prompt, suggestion)}
                className="mat-card-subtle inline-flex h-8.5 items-center gap-1.5 rounded-full px-3 text-ui text-ink-2 transition-colors hover:bg-hover hover:text-ink max-sm:min-h-10"
              >
                {suggestion.icon}
                <span>{suggestion.label}</span>
              </button>
            ))}

            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
