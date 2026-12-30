import cobaltUrl from "../../logo/silan-logo-cobalt.svg";
import monoUrl from "../../logo/silan-logo-mono.svg";
import glassUrl from "../../logo/silan-logo-quarter-glass.svg";

export type SilanLogoVariant = "cobalt" | "quarter-glass" | "mono";

export interface SilanLogoProps {
  readonly variant?: SilanLogoVariant;
  readonly size?: number;
  readonly className?: string;
  readonly decorative?: boolean;
}

const VARIANT_SRC: Readonly<Record<SilanLogoVariant, string>> = {
  cobalt: cobaltUrl,
  "quarter-glass": glassUrl,
  mono: monoUrl,
};

/**
 * Frozen Ring-0 Canon C-B quarter forget-me-not mark.
 * Consumes the retained static SVGs verbatim without altering geometry.
 */
export function SilanLogo({
  variant = "cobalt",
  size = 24,
  className,
  decorative = false,
}: SilanLogoProps) {
  return (
    <img
      src={VARIANT_SRC[variant]}
      width={size}
      height={size}
      alt={decorative ? "" : "Silan"}
      aria-hidden={decorative ? true : undefined}
      draggable={false}
      className={className ? `shrink-0 select-none ${className}` : "shrink-0 select-none"}
      style={{ width: size, height: size }}
    />
  );
}
