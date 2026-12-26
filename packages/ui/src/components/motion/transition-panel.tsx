import {
  AnimatePresence,
  motion,
  type MotionProps,
  type Transition,
  type Variant,
} from "motion/react";
import { prefersReducedMotion } from "../../foundation/index.ts";
import { cn } from "../../lib/utils.ts";

export type TransitionPanelProps = {
  children: React.ReactNode[];
  className?: string;
  transition?: Transition;
  activeIndex: number;
  variants?: { enter: Variant; center: Variant; exit: Variant };
} & MotionProps;

export function TransitionPanel({
  children,
  className,
  transition,
  variants,
  activeIndex,
  ...motionProps
}: TransitionPanelProps) {
  const reduced = prefersReducedMotion();
  const effectiveTransition: Transition = reduced
    ? { duration: 0 }
    : (transition ?? { duration: 0.18, ease: [0.16, 1, 0.3, 1] });

  return (
    <div className={cn("relative", className)}>
      <AnimatePresence
        initial={false}
        mode="popLayout"
        custom={motionProps.custom}
      >
        <motion.div
          key={activeIndex}
          variants={
            variants ?? {
              enter: { opacity: 0, y: reduced ? 0 : 4 },
              center: { opacity: 1, y: 0 },
              exit: { opacity: 0, y: reduced ? 0 : -4 },
            }
          }
          transition={effectiveTransition}
          initial="enter"
          animate="center"
          exit="exit"
          {...motionProps}
        >
          {children[activeIndex]}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
