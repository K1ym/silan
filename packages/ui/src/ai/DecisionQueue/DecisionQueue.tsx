import { Check, ChevronDown, RotateCcw } from "lucide-react";
import type { HTMLAttributes, Ref } from "react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/index.ts";
import { cn } from "../../lib/utils.ts";

export interface DecisionQueueOption {
  readonly id: string;
  readonly label: string;
  readonly recommended?: boolean;
}

export interface DecisionQueueItem {
  readonly id: string;
  readonly question: string;
  readonly context?: string;
  readonly options: readonly DecisionQueueOption[];
}

export interface DecisionQueueProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  title?: string;
  items: readonly DecisionQueueItem[];
  defaultAnswers?: Readonly<Record<string, string>>;
  onAnswer?: (itemId: string, optionId: string) => void;
  onComplete?: (answers: Record<string, string>) => void;
}

/**
 * Route A B4 Compact Progressive Decision Queue (`2 项快速确认`).
 * Absorbs affectUI `decision-inbox-clean`: first pending item expanded, trailing items
 * folded into single quiet rows; choosing an option confirms in-place and smoothly unfolds
 * the next item via `window.setTimeout` (zero `window.setInterval`).
 */
export function DecisionQueue({
  ref,
  title,
  items,
  defaultAnswers = {},
  onAnswer,
  onComplete,
  className,
  ...rest
}: DecisionQueueProps) {
  const [answers, setAnswers] = useState<Record<string, string>>(() => ({ ...defaultAnswers }));
  const firstUnansweredIdx = items.findIndex((it) => !answers[it.id]);
  const [activeIndex, setActiveIndex] = useState<number>(
    firstUnansweredIdx === -1 ? 0 : firstUnansweredIdx,
  );
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const answeredCount = items.filter((it) => Boolean(answers[it.id])).length;
  const remainingCount = items.length - answeredCount;
  const allDone = items.length > 0 && remainingCount === 0;

  const resolvedTitle =
    title ?? (allDone ? `已完成 ${items.length} 项确认` : `${remainingCount} 项快速确认`);

  const handlePick = (item: DecisionQueueItem, option: DecisionQueueOption, idx: number) => {
    const nextAnswers = { ...answers, [item.id]: option.id };
    setAnswers(nextAnswers);
    onAnswer?.(item.id, option.id);

    const nextPendingIdx = items.findIndex((it, i) => i > idx && !nextAnswers[it.id]);
    const fallbackPendingIdx =
      nextPendingIdx !== -1 ? nextPendingIdx : items.findIndex((it) => !nextAnswers[it.id]);

    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      if (fallbackPendingIdx !== -1) {
        setActiveIndex(fallbackPendingIdx);
      } else {
        setActiveIndex(-1);
        onComplete?.(nextAnswers);
      }
    }, 150);
  };

  const handleReset = () => {
    setAnswers({});
    setActiveIndex(0);
  };

  return (
    <section
      ref={ref}
      aria-label={rest["aria-label"] ?? resolvedTitle}
      data-slot="decision-queue"
      data-all-done={allDone ? "true" : undefined}
      className={cn(
        "flex flex-col overflow-hidden rounded-2xl bg-card text-card-foreground shadow-card",
        className,
      )}
      {...rest}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/65 px-4 py-3">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={cn(
              "inline-block size-2 rounded-full",
              allDone ? "bg-success" : "bg-brand",
            )}
          />
          <h2 className="m-0 text-[13.5px] font-semibold text-foreground">{resolvedTitle}</h2>
        </div>

        <div className="flex items-center gap-2">
          <span className="font-mono text-xs tabular-nums text-muted-foreground">
            {answeredCount} / {items.length}
          </span>
          {allDone ? (
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <RotateCcw className="size-3" aria-hidden="true" />
              <span>重选</span>
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-col divide-y divide-border/60">
        {items.map((item, idx) => {
          const pickedOptionId = answers[item.id];
          const pickedOption = item.options.find((o) => o.id === pickedOptionId);
          const isExpanded = activeIndex === idx && !allDone;

          return (
            <div
              key={item.id}
              data-decision-item={item.id}
              data-expanded={isExpanded ? "true" : "false"}
              className="flex flex-col"
            >
              <button
                type="button"
                aria-expanded={isExpanded}
                onClick={() => setActiveIndex(isExpanded ? -1 : idx)}
                className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-surface-subtle/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span className="flex min-w-0 items-center gap-2 text-[13.5px]">
                  {pickedOption ? (
                    <Check className="size-3.5 shrink-0 text-success-foreground" aria-hidden="true" />
                  ) : (
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">
                      {idx + 1}.
                    </span>
                  )}
                  <span
                    className={cn(
                      "truncate",
                      isExpanded ? "font-semibold text-foreground" : "font-medium text-foreground/90",
                    )}
                  >
                    {item.question}
                  </span>
                </span>

                <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                  {pickedOption ? (
                    <span className="font-medium text-foreground/85">{pickedOption.label}</span>
                  ) : null}
                  <ChevronDown
                    aria-hidden="true"
                    className={cn(
                      "size-3.5 transition-transform duration-180",
                      isExpanded ? "rotate-180" : "opacity-65",
                    )}
                  />
                </span>
              </button>

              <div
                className={cn(
                  "grid transition-[grid-template-rows] duration-200 ease-out",
                  isExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
                )}
              >
                <div className="overflow-hidden">
                  <div className="flex flex-col gap-2.5 px-4 pt-0.5 pb-3.5">
                    {item.context ? (
                      <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                        {item.context}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2">
                      {item.options.map((opt) => {
                        const isPicked = opt.id === pickedOptionId;
                        const isPrimary = isPicked || (!pickedOptionId && Boolean(opt.recommended));
                        return (
                          <Button
                            key={opt.id}
                            size="sm"
                            aria-pressed={isPicked}
                            variant={isPrimary ? "accent" : "secondary"}
                            onClick={() => handlePick(item, opt, idx)}
                          >
                            {opt.label}
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
