import { memo } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowDown } from "../icons";
import { cn } from "../lib/cn";
import { SILAN_TRANSITION_FAST, SILAN_TRANSITION_INSTANT } from "../lib/motionPresets";
import { useSilanReducedMotion } from "./SilanMotionProvider";

export type BackBottomProps = {
  visible: boolean;
  onClick: () => void;
  label?: string;
  unreadCount?: number;
  compact?: boolean;
  className?: string;
};

/**
 * Floating Liquid Glass "scroll back to bottom" pill button.
 * Composes `.mat-glass-chrome rounded-full shadow-pill` with reduced-motion-safe entrance.
 */
export const BackBottom = memo(function BackBottom({
  visible,
  onClick,
  label = "回到底部",
  unreadCount,
  compact = false,
  className,
}: BackBottomProps) {
  const reducedMotion = useSilanReducedMotion();
  const hasUnread = typeof unreadCount === "number" && Number.isFinite(unreadCount) && unreadCount > 0;
  const unreadBadge = hasUnread ? (unreadCount > 99 ? "99+" : String(Math.floor(unreadCount))) : null;

  return (
    <AnimatePresence initial={false}>
      {visible && (
        <motion.button
          key="silan-back-bottom"
          type="button"
          data-silan-control="back-bottom"
          aria-label={unreadBadge ? `${label}（${unreadBadge} 条未读）` : label}
          onClick={onClick}
          initial={reducedMotion ? false : { opacity: 0, y: 6, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reducedMotion ? undefined : { opacity: 0, y: 4, scale: 0.96 }}
          transition={reducedMotion ? SILAN_TRANSITION_INSTANT : SILAN_TRANSITION_FAST}
          className={cn(
            "mat-glass-chrome inline-flex select-none items-center rounded-full shadow-pill",
            "text-ink-2 transition-[color,box-shadow,transform] duration-fast ease-out",
            "hover:text-ink hover:shadow-pill-hover active:scale-[0.97]",
            compact ? "h-6 gap-1 px-2 text-micro leading-none" : "h-7 gap-1.5 px-2.5 text-meta leading-none",
            className,
          )}
        >
          <ArrowDown size={compact ? 11 : 12.5} className="shrink-0 text-ink-3" />
          <span className="whitespace-nowrap font-medium">{label}</span>
          {unreadBadge && (
            <span className="inline-flex min-w-4 items-center justify-center rounded-full bg-accent-tint px-1 py-0.5 font-mono text-micro leading-none text-accent-ink tabular-nums">
              {unreadBadge}
            </span>
          )}
        </motion.button>
      )}
    </AnimatePresence>
  );
});
