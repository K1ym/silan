import { useAnimate } from "motion/react-mini";
import type { ReactNode } from "react";
import { MOTION_DURATIONS_MS, prefersReducedMotion } from "../foundation/index.ts";

export interface MotionPresenceProps {
  children: ReactNode;
}

/**
 * Thin adapter over `motion/react-mini` WAAPI engine (motion.md §6, Decision #6 = A).
 * 85% of UI transitions remain pure CSS; this port isolates the optional 15% imperative WAAPI path.
 */
export function useMotionAnimate() {
  return useAnimate();
}

export function getEffectiveDurationMs(token: keyof typeof MOTION_DURATIONS_MS): number {
  if (prefersReducedMotion()) {
    if (token === "popoverIn" || token === "exitBase") return 80;
    if (token === "base" || token === "slow") return 100;
    return 0;
  }
  return MOTION_DURATIONS_MS[token];
}
