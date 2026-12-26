import { Check } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils.ts";

export interface StepperStep {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly content?: ReactNode;
}

export interface StepperProps extends HTMLAttributes<HTMLDivElement> {
  steps: readonly StepperStep[];
  activeIndex: number;
  onStepChange?: (index: number) => void;
  orientation?: "horizontal" | "vertical";
  allowStepClick?: boolean;
}

export function Stepper({
  steps,
  activeIndex,
  onStepChange,
  orientation = "horizontal",
  allowStepClick = true,
  className,
  ...rest
}: StepperProps) {
  const safeIndex = Math.max(0, Math.min(steps.length - 1, activeIndex));
  const activeStep = steps[safeIndex];

  if (orientation === "vertical") {
    return (
      <div
        data-slot="stepper"
        data-orientation="vertical"
        className={cn("flex flex-col", className)}
        {...rest}
      >
        {steps.map((step, idx) => {
          const state = idx < safeIndex ? "completed" : idx === safeIndex ? "current" : "upcoming";
          const isLast = idx === steps.length - 1;
          return (
            <div key={step.id} data-step-state={state} className="flex gap-3">
              <div className="flex flex-col items-center">
                <button
                  type="button"
                  disabled={!allowStepClick}
                  aria-current={state === "current" ? "step" : undefined}
                  onClick={() => allowStepClick && onStepChange?.(idx)}
                  className={cn(
                    "inline-flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    allowStepClick && "cursor-pointer",
                    state === "completed"
                      ? "border-primary bg-primary text-primary-foreground"
                      : state === "current"
                        ? "border-foreground bg-card text-foreground ring-2 ring-foreground/12"
                        : "border-border-strong bg-card text-muted-foreground",
                  )}
                >
                  {state === "completed" ? <Check className="size-3.5" aria-hidden="true" /> : idx + 1}
                </button>
                {!isLast ? (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "my-1 w-px flex-1 min-h-5 transition-colors",
                      idx < safeIndex ? "bg-foreground/45" : "bg-border",
                    )}
                  />
                ) : null}
              </div>

              <div className={cn("flex min-w-0 flex-1 flex-col gap-1.5", !isLast && "pb-5")}>
                <button
                  type="button"
                  disabled={!allowStepClick}
                  onClick={() => allowStepClick && onStepChange?.(idx)}
                  className={cn(
                    "flex flex-col text-left outline-none",
                    allowStepClick && "cursor-pointer",
                  )}
                >
                  <span
                    className={cn(
                      "text-[13px] leading-snug",
                      state === "upcoming" ? "font-normal text-muted-foreground" : "font-medium text-foreground",
                    )}
                  >
                    {step.title}
                  </span>
                  {step.description ? (
                    <span className="text-xs leading-relaxed text-muted-foreground">{step.description}</span>
                  ) : null}
                </button>
                {state === "current" && step.content ? (
                  <div className="mt-1 rounded-[10px] border border-border/75 bg-card p-3.5 shadow-xs">
                    {step.content}
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div
      data-slot="stepper"
      data-orientation="horizontal"
      className={cn("flex flex-col gap-4", className)}
      {...rest}
    >
      <ol className="m-0 flex list-none items-center gap-2 p-0">
        {steps.map((step, idx) => {
          const state = idx < safeIndex ? "completed" : idx === safeIndex ? "current" : "upcoming";
          const isLast = idx === steps.length - 1;
          return (
            <li key={step.id} data-step-state={state} className={cn("flex items-center gap-2", !isLast && "flex-1")}>
              <button
                type="button"
                disabled={!allowStepClick}
                aria-current={state === "current" ? "step" : undefined}
                onClick={() => allowStepClick && onStepChange?.(idx)}
                className={cn(
                  "group inline-flex min-w-0 items-center gap-2 rounded-md py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  allowStepClick && "cursor-pointer",
                )}
              >
                <span
                  className={cn(
                    "inline-flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium tabular-nums transition-colors",
                    state === "completed"
                      ? "border-primary bg-primary text-primary-foreground"
                      : state === "current"
                        ? "border-foreground bg-card text-foreground ring-2 ring-foreground/12"
                        : "border-border-strong bg-card text-muted-foreground",
                  )}
                >
                  {state === "completed" ? <Check className="size-3.5" aria-hidden="true" /> : idx + 1}
                </span>
                <span className="flex min-w-0 flex-col">
                  <span
                    className={cn(
                      "truncate text-[13px] leading-tight",
                      state === "upcoming"
                        ? "font-normal text-muted-foreground group-hover:text-foreground"
                        : "font-medium text-foreground",
                    )}
                  >
                    {step.title}
                  </span>
                  {step.description ? (
                    <span className="hidden truncate text-[11px] text-muted-foreground sm:block">
                      {step.description}
                    </span>
                  ) : null}
                </span>
              </button>
              {!isLast ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    "h-px flex-1 transition-colors",
                    idx < safeIndex ? "bg-foreground/45" : "bg-border",
                  )}
                />
              ) : null}
            </li>
          );
        })}
      </ol>

      {activeStep?.content ? (
        <div
          data-slot="stepper-content"
          className="rounded-[12px] border border-border/80 bg-card p-4 shadow-xs"
        >
          {activeStep.content}
        </div>
      ) : null}
    </div>
  );
}
