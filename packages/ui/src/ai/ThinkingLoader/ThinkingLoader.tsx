import { Check } from "lucide-react";
import type { HTMLAttributes, Ref } from "react";
import { useEffect, useState } from "react";
import { prefersReducedMotion } from "../../foundation/index.ts";
import { cn } from "../../lib/utils.ts";

export type ThinkingLoaderStatus = "thinking" | "settled";

export interface ThinkingLoaderProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  status?: ThinkingLoaderStatus;
  phases?: readonly string[];
  phaseIntervalMs?: number;
  elapsedSeconds?: number;
  settledLabel?: string;
}

const DEFAULT_THINKING_PHASES: readonly string[] = [
  "思考中…",
  "正在核对上下文…",
  "正在整理要点…",
];

const RAY_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315] as const;

/**
 * 8-ray staggered attenuation micro-spinner absorbed from affectUI `thinking-loader-clean`.
 * Pure SVG + token opacity stagger, zero `filter: blur(...)`, zero `window.setInterval`.
 */
export function ThinkingRaySpinner({
  active = true,
  className,
}: {
  active?: boolean;
  className?: string;
}) {
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (!active || prefersReducedMotion()) return;
    const id = window.setTimeout(() => {
      setStep((prev) => (prev + 1) % 8);
    }, 110);
    return () => window.clearTimeout(id);
  }, [active, step]);

  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      data-slot="thinking-ray-spinner"
      className={cn("size-3.5 shrink-0 text-muted-foreground", className)}
    >
      {RAY_ANGLES.map((deg, idx) => {
        const dist = (idx - step + 8) % 8;
        const opacity = active ? Math.max(0.18, 1 - dist * 0.115) : 0.55;
        return (
          <line
            key={deg}
            x1="8"
            y1="1.8"
            x2="8"
            y2="4.4"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            opacity={opacity}
            transform={`rotate(${deg} 8 8)`}
          />
        );
      })}
    </svg>
  );
}

/**
 * Route A B6 / B1 Quiet Thinking Indicator (`ThinkingLoader`).
 * Cycles calm phase copy using `window.setTimeout` (never `setInterval` or `filter: blur`)
 * and settles into an understated `已思考 Xs` caption.
 */
export function ThinkingLoader({
  ref,
  status = "thinking",
  phases = DEFAULT_THINKING_PHASES,
  phaseIntervalMs = 2200,
  elapsedSeconds = 2,
  settledLabel,
  className,
  ...rest
}: ThinkingLoaderProps) {
  const [phaseIdx, setPhaseIdx] = useState(0);
  const safePhases = phases.length > 0 ? phases : DEFAULT_THINKING_PHASES;

  useEffect(() => {
    if (status !== "thinking" || safePhases.length <= 1 || prefersReducedMotion()) return;
    const id = window.setTimeout(() => {
      setPhaseIdx((prev) => (prev + 1) % safePhases.length);
    }, phaseIntervalMs);
    return () => window.clearTimeout(id);
  }, [status, safePhases.length, phaseIntervalMs, phaseIdx]);

  const isSettled = status === "settled";
  const label = isSettled
    ? (settledLabel ?? `已思考 ${elapsedSeconds}s`)
    : (safePhases[phaseIdx % safePhases.length] ?? "思考中…");

  return (
    <div
      ref={ref}
      role="status"
      aria-live="polite"
      data-slot="thinking-loader"
      data-status={status}
      className={cn(
        "inline-flex h-6 items-center gap-1.5 text-[13px] font-normal text-muted-foreground select-none",
        className,
      )}
      {...rest}
    >
      {isSettled ? (
        <Check className="size-3.5 shrink-0 text-muted-foreground/80" aria-hidden="true" />
      ) : (
        <ThinkingRaySpinner active />
      )}
      <span
        key={isSettled ? "settled" : phaseIdx}
        className="animate-in fade-in slide-in-from-bottom-0.5 duration-200 tabular-nums"
      >
        {label}
      </span>
    </div>
  );
}
