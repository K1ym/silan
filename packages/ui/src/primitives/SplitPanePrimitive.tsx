import type { HTMLAttributes, KeyboardEvent, PointerEvent, Ref } from "react";
import { useEffect, useRef } from "react";
import { WORKSPACE_LAYOUT_CONSTRAINTS, cx } from "../foundation/index.ts";

export interface ThreePaneState {
  containerWidth: number;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  artifactWidth: number;
  artifactOpen: boolean;
}

export interface ThreePaneResult {
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  artifactWidth: number;
  streamWidth: number;
}

export interface SplitPaneHandleProps extends Omit<HTMLAttributes<HTMLDivElement>, "onResize"> {
  ref?: Ref<HTMLDivElement>;
  label: string; value: number; min: number; max: number;
  direction?: "start" | "end"; onResize: (nextValue: number) => void;
}

const { sidebar: SB, stream: ST, artifact: AR } = WORKSPACE_LAYOUT_CONSTRAINTS;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** Enforces 200–280 / min 520 / 320–560px conservation (spacing-layout.md §3). */
export function reconcileThreePaneWidths(state: ThreePaneState, target: "sidebar" | "artifact", desiredWidth: number): ThreePaneResult {
  let sidebarCollapsed = state.sidebarCollapsed;
  let sidebarWidth = clamp(state.sidebarWidth, SB.min, SB.max);
  let artifactWidth = clamp(state.artifactWidth, AR.min, AR.max);
  const avail = Math.max(state.containerWidth, ST.min);
  if (target === "sidebar") {
    const maxSb = Math.min(SB.max, Math.max(0, avail - ST.min - (state.artifactOpen ? artifactWidth : 0)));
    sidebarCollapsed = desiredWidth < SB.min * 0.6 || maxSb < SB.min;
    if (!sidebarCollapsed) sidebarWidth = clamp(desiredWidth, SB.min, maxSb);
  } else {
    const clampedAr = clamp(desiredWidth, AR.min, AR.max);
    if (avail - (sidebarCollapsed ? 0 : sidebarWidth) - clampedAr < ST.min) sidebarCollapsed = true;
    const maxAr = Math.min(AR.max, Math.max(AR.min, avail - (sidebarCollapsed ? 0 : sidebarWidth) - ST.min));
    artifactWidth = clamp(clampedAr, AR.min, maxAr);
  }
  const streamWidth = Math.max(ST.min, avail - (sidebarCollapsed ? 0 : sidebarWidth) - (state.artifactOpen ? artifactWidth : 0));
  return { sidebarWidth, sidebarCollapsed, artifactWidth, streamWidth };
}

export function SplitPaneHandle({ ref, label, value, min, max, direction = "start", onResize, className, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown, ...rest }: SplitPaneHandleProps) {
  const drag = useRef<{ startX: number; startVal: number; raf: number | null; pending: number | null }>({ startX: 0, startVal: value, raf: null, pending: null });
  const sign = direction === "end" ? -1 : 1;
  useEffect(() => () => { if (drag.current.raf !== null) window.cancelAnimationFrame(drag.current.raf); drag.current.raf = null; }, []);
  const handleDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { startX: e.clientX, startVal: value, raf: null, pending: null };
    onPointerDown?.(e);
  };
  const handleMove = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      drag.current.pending = clamp(drag.current.startVal + (e.clientX - drag.current.startX) * sign, min, max);
      if (drag.current.raf === null) {
        drag.current.raf = window.requestAnimationFrame(() => {
          drag.current.raf = null;
          if (drag.current.pending !== null) { const v = drag.current.pending; drag.current.pending = null; onResize(Math.round(v)); }
        });
      }
    }
    onPointerMove?.(e);
  };
  const finishDrag = (e: PointerEvent<HTMLDivElement>, cb?: (ev: PointerEvent<HTMLDivElement>) => void) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (drag.current.raf !== null) { window.cancelAnimationFrame(drag.current.raf); drag.current.raf = null; }
    if (drag.current.pending !== null) { const v = drag.current.pending; drag.current.pending = null; onResize(Math.round(v)); }
    cb?.(e);
  };
  const handleKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 40 : 12;
    if (e.key === "ArrowLeft") { e.preventDefault(); onResize(clamp(value - step * sign, min, max)); }
    else if (e.key === "ArrowRight") { e.preventDefault(); onResize(clamp(value + step * sign, min, max)); }
    else if (e.key === "Home") { e.preventDefault(); onResize(min); }
    else if (e.key === "End") { e.preventDefault(); onResize(max); }
    onKeyDown?.(e);
  };
  return (
    <div
      ref={ref} role="separator" tabIndex={0} aria-orientation="vertical" aria-label={label}
      aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} className={cx("silan-split-handle", className)}
      onPointerDown={handleDown} onPointerMove={handleMove}
      onPointerUp={(e) => finishDrag(e, onPointerUp)} onPointerCancel={(e) => finishDrag(e, onPointerCancel)}
      onKeyDown={handleKey} {...rest}
    />
  );
}
