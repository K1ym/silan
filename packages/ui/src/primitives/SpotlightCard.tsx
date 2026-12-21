import {
  useCallback,
  useEffect,
  useRef,
  type HTMLAttributes,
  type PointerEvent,
  type ReactNode,
} from "react";
import { cn } from "../lib/cn";
import { useSilanReducedMotion } from "./SilanMotionProvider";

export type SpotlightCardVariant = "surface" | "frosted" | "refraction";
export type SpotlightCardPadding = "none" | "sm" | "md" | "lg";

export interface SpotlightCardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: SpotlightCardVariant;
  padding?: SpotlightCardPadding;
  /** Enables native-refresh-rate rAF optical spotlight tracking. */
  interactive?: boolean;
  children?: ReactNode;
}

const VARIANT_CLASSES: Record<SpotlightCardVariant, string> = {
  surface: "mat-card rounded-card",
  frosted: "mat-frosted-panel rounded-card",
  refraction: "mat-optical-surface rounded-drawer",
};

const PADDING_CLASSES: Record<SpotlightCardPadding, string> = {
  none: "",
  sm: "p-3.5",
  md: "p-5",
  lg: "p-7",
};

/**
 * Apple / Linear–calibrated optical specular spotlight card (`@silan/ui/core`).
 * Tracks pointer coordinates via native-refresh-rate `requestAnimationFrame` into CSS custom
 * properties (`--spot-x`, `--spot-y`, `--spot-opacity`), producing a refined daylight cobalt
 * reflection with zero React re-renders and automatic static fallback under `prefers-reduced-motion`.
 */
export function SpotlightCard({
  variant = "surface",
  padding = "md",
  interactive = true,
  className,
  children,
  onPointerMove,
  onPointerLeave,
  ...rest
}: SpotlightCardProps) {
  const reducedMotion = useSilanReducedMotion();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const coordsRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  const handlePointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      onPointerMove?.(event);
      if (!interactive || reducedMotion || event.pointerType === "touch") return;
      const el = cardRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      coordsRef.current = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      };
      if (rafRef.current === null && typeof requestAnimationFrame === "function") {
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = null;
          const node = cardRef.current;
          const pos = coordsRef.current;
          if (!node || !pos) return;
          node.style.setProperty("--spot-x", `${Math.round(pos.x)}px`);
          node.style.setProperty("--spot-y", `${Math.round(pos.y)}px`);
          node.style.setProperty("--spot-opacity", "1");
        });
      }
    },
    [interactive, reducedMotion, onPointerMove],
  );

  const handlePointerLeave = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      onPointerLeave?.(event);
      const el = cardRef.current;
      if (el) {
        el.style.setProperty("--spot-opacity", "0");
      }
    },
    [onPointerLeave],
  );

  return (
    <div
      ref={cardRef}
      data-silan-surface="spotlight-card"
      data-spotlight-variant={variant}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={cn(
        "mat-spotlight-card",
        VARIANT_CLASSES[variant],
        PADDING_CLASSES[padding],
        className,
      )}
      {...rest}
    >
      <div className="relative z-10">{children}</div>
    </div>
  );
}
