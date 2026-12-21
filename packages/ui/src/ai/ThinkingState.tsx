import { memo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CaretDown, CaretRight } from "../icons";
import { disclosureVariants } from "../lib/motionPresets";
import { ElapsedTime } from "../primitives/ElapsedTime";
import { useSilanReducedMotion } from "../primitives/SilanMotionProvider";

export type ThinkingStateProps = {
  thinking: string;
  isStreaming?: boolean;
  hasAnswerText?: boolean;
  expanded?: boolean;
  onToggle?: (next: boolean) => void;
  startedAtMs?: number;
  elapsedMs?: number;
  showElapsed?: boolean;
};

/**
 * De-cardified margin-note reasoning disclosure:
 * - 1px `--line-strong` left hairline rail + 12px left padding (no boxed card)
 * - Auto-expands while thinking before answer text arrives; auto-collapses once prose begins
 * - Supports optional controlled `expanded` / `onToggle` and optional `ElapsedTime` indicator
 */
export const ThinkingState = memo(function ThinkingState({
  thinking,
  isStreaming = false,
  hasAnswerText = false,
  expanded,
  onToggle,
  startedAtMs,
  elapsedMs,
  showElapsed,
}: ThinkingStateProps) {
  const reducedMotion = useSilanReducedMotion();
  const [localOpen, setLocalOpen] = useState<boolean | null>(null);

  if (!thinking.trim()) return null;

  const isActiveThinking = isStreaming && !hasAnswerText;
  const open = expanded !== undefined ? expanded : (localOpen ?? isActiveThinking);
  const shouldShowElapsed = showElapsed ?? (startedAtMs !== undefined || elapsedMs !== undefined);

  const handleToggle = () => {
    const next = !open;
    setLocalOpen(next);
    onToggle?.(next);
  };

  return (
    <div className="border-l border-line-strong pl-3">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={handleToggle}
          aria-expanded={open}
          className="inline-flex items-center gap-1 py-0.5 text-left text-meta leading-ui text-ink-3 transition-colors hover:text-ink"
        >
          {open ? <CaretDown size={11.5} /> : <CaretRight size={11.5} />}
          {isActiveThinking && (
            <span
              aria-hidden
              className={reducedMotion ? "size-1.5 shrink-0 rounded-full bg-accent" : "size-1.5 shrink-0 rounded-full bg-accent animate-pulse"}
            />
          )}
          <span>{isActiveThinking ? "思考中" : "思考过程"}</span>
        </button>
        {shouldShowElapsed && (
          <ElapsedTime running={isActiveThinking} startedAtMs={startedAtMs} elapsedMs={elapsedMs} />
        )}
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="thinking-body"
            variants={disclosureVariants}
            initial={reducedMotion ? false : "hidden"}
            animate="visible"
            exit={reducedMotion ? undefined : "exit"}
            className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap text-ui leading-prose text-ink-3"
          >
            {thinking}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});
