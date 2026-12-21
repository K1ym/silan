import { useEffect, useRef, useState } from "react";
import { cn } from "../lib/cn";
import { useSilanReducedMotion } from "./SilanMotionProvider";

export type ElapsedTimeProps = {
  running?: boolean;
  startedAtMs?: number;
  elapsedMs?: number;
  prefix?: string;
  className?: string;
};

export function formatElapsedDuration(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (safe < 1000) return `${Math.round(safe)}ms`;
  const totalSec = safe / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`;
  const mins = Math.floor(totalSec / 60);
  const remSec = Math.floor(totalSec % 60);
  return `${mins}m ${String(remSec).padStart(2, "0")}s`;
}

/**
 * Calm AffectUI-inspired elapsed timer in IBM Plex Mono (weight 400) + `tabular-nums`.
 * Ticks ONLY while `running` is true (200ms normally, 1000ms under reduced motion).
 */
export function ElapsedTime({
  running = false,
  startedAtMs,
  elapsedMs,
  prefix,
  className,
}: ElapsedTimeProps) {
  const reducedMotion = useSilanReducedMotion();
  const fallbackStartRef = useRef<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const shouldTick = running && elapsedMs === undefined;

  if (shouldTick && startedAtMs === undefined && fallbackStartRef.current === null) {
    fallbackStartRef.current = Date.now();
  }
  if (!shouldTick) {
    fallbackStartRef.current = null;
  }

  useEffect(() => {
    if (!shouldTick) return;
    setNowMs(Date.now());
    const intervalMs = reducedMotion ? 1000 : 200;
    const id = globalThis.setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => globalThis.clearInterval(id);
  }, [shouldTick, reducedMotion]);

  const effectiveStart = startedAtMs ?? fallbackStartRef.current;
  const resolvedMs =
    elapsedMs !== undefined
      ? elapsedMs
      : effectiveStart !== null && effectiveStart !== undefined
        ? Math.max(0, nowMs - effectiveStart)
        : null;

  if (resolvedMs === null) return null;

  return (
    <span
      data-running={running ? "true" : undefined}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 font-mono font-normal text-micro leading-none text-ink-3 tabular-nums",
        className,
      )}
    >
      {prefix && <span>{prefix}</span>}
      <span>{formatElapsedDuration(resolvedMs)}</span>
    </span>
  );
}
