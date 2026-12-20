import type { Transition, Variants } from "motion/react";

/**
 * Single-source motion physics & calm variants for Silan (`<= 80 LOC`, pure TS).
 * Strictly GPU-composited (`transform` & `opacity` only), zero layout thrashing.
 */
export const SILAN_EASE: [number, number, number, number] = [0.23, 1, 0.32, 1];

export const SILAN_SPRING_SNAPPY: Transition = {
  type: "spring",
  stiffness: 460,
  damping: 36,
  mass: 0.72,
};

export const SILAN_SPRING_GLIDE: Transition = {
  type: "spring",
  stiffness: 520,
  damping: 40,
  mass: 0.65,
};

export const SILAN_TRANSITION_FAST: Transition = {
  duration: 0.14,
  ease: SILAN_EASE,
};

export const SILAN_TRANSITION_BASE: Transition = {
  duration: 0.18,
  ease: SILAN_EASE,
};

export const SILAN_TRANSITION_INSTANT: Transition = {
  duration: 0,
};

export const fadeUpVariants: Variants = {
  hidden: { opacity: 0, y: 6 },
  visible: { opacity: 1, y: 0, transition: SILAN_TRANSITION_BASE },
  exit: { opacity: 0, y: -2, transition: SILAN_TRANSITION_FAST },
};

export const disclosureVariants: Variants = {
  hidden: { opacity: 0, y: -4 },
  visible: { opacity: 1, y: 0, transition: SILAN_TRANSITION_FAST },
  exit: { opacity: 0, y: -4, transition: SILAN_TRANSITION_FAST },
};

export const popoverVariants: Variants = {
  hidden: { opacity: 0, scale: 0.97, y: 3 },
  visible: { opacity: 1, scale: 1, y: 0, transition: SILAN_TRANSITION_FAST },
  exit: { opacity: 0, scale: 0.97, y: 2, transition: SILAN_TRANSITION_FAST },
};

export const chipRevealVariants: Variants = {
  hidden: { opacity: 0, y: 3 },
  visible: { opacity: 1, y: 0, transition: SILAN_TRANSITION_FAST },
};
