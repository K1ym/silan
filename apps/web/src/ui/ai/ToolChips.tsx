import { memo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CaretDown, CaretRight, Wrench } from "@/ui/icons";
import { chipRevealVariants, disclosureVariants } from "@/lib/motionPresets";
import { useSilanReducedMotion } from "@/ui/SilanMotionProvider";
import type { AgentToolCall, AgentToolCallStatus } from "@/types/domain";
import { cn } from "@/lib/cn";

const TOOL_STATUS_META: Record<AgentToolCallStatus, { label: string; dot: string }> = {
  requested: { label: "已请求", dot: "bg-ink-4" },
  running: { label: "处理中", dot: "bg-accent" },
  completed: { label: "已完成", dot: "bg-green" },
  failed: { label: "未完成", dot: "bg-red" },
};

function formatToolArgs(args?: Record<string, unknown>): string | null {
  if (!args || Object.keys(args).length === 0) return null;
  try {
    return JSON.stringify(args, null, 2).slice(0, 600);
  } catch {
    return null;
  }
}

/**
 * Honest tool call trajectory list:
 * Strictly distinguishes `requested` ("已请求") vs `running` ("处理中") vs `completed` ("已完成") vs `failed` ("未完成").
 */
export const ToolChips = memo(function ToolChips({
  toolCalls,
}: {
  toolCalls: readonly AgentToolCall[];
}) {
  const reducedMotion = useSilanReducedMotion();
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  if (toolCalls.length === 0) return null;

  return (
    <div className="mb-2 divide-y divide-line-soft rounded-row border border-line-soft bg-canvas">
      {toolCalls.map((tc, idx) => {
        const key = tc.id ?? `${tc.name}-${idx}`;
        const status = TOOL_STATUS_META[tc.status] ?? TOOL_STATUS_META.requested;
        const argsText = formatToolArgs(tc.arguments);
        const hasDetail = Boolean(argsText || tc.resultPreview);
        const isOpen = expandedKey === key;

        return (
          <motion.div
            key={key}
            variants={chipRevealVariants}
            initial={reducedMotion ? false : "hidden"}
            animate="visible"
          >
            <button
              type="button"
              disabled={!hasDetail}
              onClick={() => hasDetail && setExpandedKey((cur) => (cur === key ? null : key))}
              aria-expanded={hasDetail ? isOpen : undefined}
              className={cn(
                "flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-meta text-ink-3",
                hasDetail && "transition-colors hover:bg-hover hover:text-ink",
              )}
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                {hasDetail ? (isOpen ? <CaretDown size={11} className="shrink-0" /> : <CaretRight size={11} className="shrink-0" />) : null}
                <Wrench size={12.5} className="shrink-0 text-ink-4" />
                <span className="truncate font-mono text-ink-2">{tc.name}</span>
              </span>
              <span className="inline-flex shrink-0 items-center gap-1.5 text-micro text-ink-3">
                <span aria-hidden className={cn("size-1.5 rounded-full", status.dot)} />
                <span>{status.label}</span>
              </span>
            </button>
            <AnimatePresence initial={false}>
              {isOpen && hasDetail && (
                <motion.div
                  variants={disclosureVariants}
                  initial={reducedMotion ? false : "hidden"}
                  animate="visible"
                  exit={reducedMotion ? undefined : "exit"}
                  className="border-t border-line-soft px-3 py-2"
                >
                  {argsText && (
                    <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-micro text-ink-3">
                      {argsText}
                    </pre>
                  )}
                  {tc.resultPreview && (
                    <div className="mt-1.5 text-micro text-ink-2">{tc.resultPreview}</div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        );
      })}
    </div>
  );
});
