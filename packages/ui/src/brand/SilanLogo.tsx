import type { CSSProperties } from "react";
import cobaltLogoUrl from "../../logo/silan-logo-cobalt.svg?url";
import monoLogoUrl from "../../logo/silan-logo-mono.svg?url";
import quarterGlassLogoUrl from "../../logo/silan-logo-quarter-glass.svg?url";
import { cx } from "../foundation/index.ts";
import styles from "./SilanLogo.module.css";

export type SilanLogoVariant = "cobalt" | "quarter-glass" | "mono";

export interface SilanLogoProps {
  /** Ring-2 visual variant wrapping the frozen Ring-0 Canon C-B SVG assets. */
  variant?: SilanLogoVariant;
  /** Rendered square size in CSS px (minimum 20px per iconography.md §5). */
  size?: number;
  /** Accessible name when decorative is false. */
  label?: string;
  /** Marks the logo decorative (aria-hidden) when paired beside visible Silan text. */
  decorative?: boolean;
  className?: string;
}

const MIN_LOGO_SIZE_PX = 20;

export function SilanLogo({
  variant = "cobalt",
  size = 28,
  label = "Silan",
  decorative = false,
  className,
}: SilanLogoProps) {
  const safeSize = Math.max(MIN_LOGO_SIZE_PX, Math.round(size));
  const boxStyle: CSSProperties = { width: safeSize, height: safeSize };

  if (variant === "mono") {
    const maskValue = `url("${monoLogoUrl}")`;
    const maskStyle: CSSProperties = {
      maskImage: maskValue,
      WebkitMaskImage: maskValue,
    };
    return (
      <span
        className={cx(styles.root, className)}
        style={boxStyle}
        data-logo-variant="mono"
        role={decorative ? undefined : "img"}
        aria-label={decorative ? undefined : label}
        aria-hidden={decorative || undefined}
      >
        <span className={styles.monoMask} style={maskStyle} aria-hidden="true" />
      </span>
    );
  }

  const src = variant === "quarter-glass" ? quarterGlassLogoUrl : cobaltLogoUrl;

  return (
    <span
      className={cx(styles.root, className)}
      style={boxStyle}
      data-logo-variant={variant}
    >
      <img
        src={src}
        alt={decorative ? "" : label}
        aria-hidden={decorative || undefined}
        width={safeSize}
        height={safeSize}
        className={styles.img}
        draggable={false}
      />
    </span>
  );
}
