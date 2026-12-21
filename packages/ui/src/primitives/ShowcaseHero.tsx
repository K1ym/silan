import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../lib/cn";
import {
  AmbientBackdrop,
  type AmbientBackdropIntensity,
  type AmbientBackdropTone,
} from "./AmbientBackdrop";

export interface ShowcaseHeroProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  eyebrow?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
  /** Optional floating interactive visual showcase on the right (or below on mobile). */
  visual?: ReactNode;
  backdropTone?: AmbientBackdropTone;
  backdropIntensity?: AmbientBackdropIntensity;
  grid?: boolean;
}

/**
 * Editorial, borderless-feeling expansive hero layout primitive (`@silan/ui/core`).
 * Pairs authoritative `Outfit` display typography (`34px–44px`, weight 600, tight `-0.025em` tracking)
 * with generous breathing room and a floating frosted showcase stage over `AmbientBackdrop`.
 */
export function ShowcaseHero({
  eyebrow,
  title,
  subtitle,
  actions,
  meta,
  visual,
  backdropTone = "cobalt",
  backdropIntensity = "balanced",
  grid = true,
  className,
  ...rest
}: ShowcaseHeroProps) {
  return (
    <section
      data-silan-surface="showcase-hero"
      className={cn("relative min-w-0", className)}
      {...rest}
    >
      <AmbientBackdrop
        tone={backdropTone}
        intensity={backdropIntensity}
        grid={grid}
        className="px-6 py-8 sm:px-8 sm:py-10 lg:px-11 lg:py-12"
      >
        <div
          className={cn(
            "grid grid-cols-1 items-center gap-8 lg:gap-10",
            visual ? "lg:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)]" : "max-w-3xl",
          )}
        >
          <div className="flex min-w-0 flex-col items-start gap-4">
            {eyebrow && <div className="flex flex-wrap items-center gap-2">{eyebrow}</div>}

            <h1 className="font-display text-display font-title leading-display tracking-display text-ink sm:text-display-lg">
              {title}
            </h1>

            {subtitle && (
              <p className="max-w-xl text-read leading-prose text-ink-2">{subtitle}</p>
            )}

            {actions && (
              <div className="mt-1 flex flex-wrap items-center gap-2.5">{actions}</div>
            )}

            {meta && <div className="mt-1 flex flex-wrap items-center gap-3">{meta}</div>}
          </div>

          {visual && <div className="min-w-0">{visual}</div>}
        </div>
      </AmbientBackdrop>
    </section>
  );
}
