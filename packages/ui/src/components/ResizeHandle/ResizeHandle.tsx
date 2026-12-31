import { useRef, useState, type PointerEvent } from "react";
import { cn } from "../../lib/cn.ts";

export interface ResizeHandleProps {
  readonly orientation: "vertical" | "horizontal";
  readonly ariaLabel: string;
  readonly onDragStart?: () => void;
  readonly onDragDelta: (deltaFromStartPx: number, clientPosPx: number) => void;
  readonly onDragEnd?: (deltaFromStartPx: number, clientPosPx: number) => void;
  readonly onDoubleClickReset?: () => void;
  readonly className?: string;
}

export function ResizeHandle({
  orientation,
  ariaLabel,
  onDragStart,
  onDragDelta,
  onDragEnd,
  onDoubleClickReset,
  className,
}: ResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const startPosRef = useRef<number | null>(null);
  const latestPosRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);

  const isVertical = orientation === "vertical";

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const pos = isVertical ? e.clientX : e.clientY;
    startPosRef.current = pos;
    latestPosRef.current = pos;
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
    onDragStart?.();
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (startPosRef.current === null) return;
    latestPosRef.current = isVertical ? e.clientX : e.clientY;
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      if (startPosRef.current === null) return;
      const delta = latestPosRef.current - startPosRef.current;
      onDragDelta(delta, latestPosRef.current);
    });
  };

  const finishDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (startPosRef.current === null) return;
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const endPos = isVertical ? e.clientX : e.clientY;
    const totalDelta = endPos - startPosRef.current;
    startPosRef.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    onDragEnd?.(totalDelta, endPos);
  };

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      aria-label={ariaLabel}
      tabIndex={0}
      data-dragging={dragging ? "true" : undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onDoubleClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onDoubleClickReset?.();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onDoubleClickReset?.();
        }
      }}
      className={cn(
        "group/splitter relative z-20 shrink-0 select-none touch-none outline-none",
        isVertical
          ? "w-1.5 -mx-[3px] cursor-col-resize flex items-stretch justify-center"
          : "h-1.5 -my-[3px] cursor-row-resize flex flex-col justify-center items-stretch",
        className,
      )}
    >
      <span
        className={cn(
          "block rounded-pill transition-colors duration-150",
          isVertical ? "w-[2px] h-full" : "h-[2px] w-full",
          dragging
            ? "bg-accent"
            : "bg-transparent group-hover/splitter:bg-accent group-focus-visible/splitter:bg-accent",
        )}
      />
    </div>
  );
}
