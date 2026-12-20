import { memo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CaretDown, CaretRight } from "@/ui/icons";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import { disclosureVariants } from "@/lib/motionPresets";
import { useSilanReducedMotion } from "@/ui/SilanMotionProvider";

/**
 * Calm collapsible reasoning block:
 * - Expands automatically while thinking before answer text begins arriving.
 * - Auto-collapses once reply text starts streaming (unless manually toggled).
 * - Remains expandable in the live session after turn completion.
 */
export const ThinkingState = memo(function ThinkingState({
  thinking,
  isStreaming = false,
  hasAnswerText = false,
}: {
  thinking: string;
  isStreaming?: boolean;
  hasAnswerText?: boolean;
}) {
  const reducedMotion = useSilanReducedMotion();
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);

  if (!thinking.trim()) return null;

  const isActiveThinking = isStreaming && !hasAnswerText;
  const open = manualOpen ?? isActiveThinking;

  return (
    <div className="mb-2 rounded-row border border-line-soft bg-canvas">
      <button
        type="button"
        onClick={() => setManualOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-meta text-ink-3 transition-colors hover:text-ink"
      >
        {open ? <CaretDown size={12} /> : <CaretRight size={12} />}
        <SilanUiIcon name="deliberate" size={12.5} />
        <span>{isActiveThinking ? "思考中" : "思考过程"}</span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="thinking-body"
            variants={disclosureVariants}
            initial={reducedMotion ? false : "hidden"}
            animate="visible"
            exit={reducedMotion ? undefined : "exit"}
            className="border-t border-line-soft px-3 py-2 whitespace-pre-wrap text-meta leading-prose text-ink-3"
          >
            {thinking}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});
