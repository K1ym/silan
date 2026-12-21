import { forwardRef, useCallback, useEffect, useRef, useState, type CSSProperties, type HTMLAttributes } from "react";
import { cn } from "../lib/cn";

export type ScrollShadowProps = HTMLAttributes<HTMLDivElement> & {
  orientation?: "vertical" | "horizontal";
  enabled?: boolean;
  size?: number;
  hideScrollBar?: boolean;
};

function buildMask(orientation: "vertical" | "horizontal", start: boolean, end: boolean, size: number): string | undefined {
  if (!start && !end) return undefined;
  const dir = orientation === "horizontal" ? "to right" : "to bottom";
  const px = `${Math.max(4, Math.round(size))}px`;
  if (start && end) return `linear-gradient(${dir}, transparent, var(--ink) ${px}, var(--ink) calc(100% - ${px}), transparent)`;
  if (start) return `linear-gradient(${dir}, transparent, var(--ink) ${px}, var(--ink))`;
  return `linear-gradient(${dir}, var(--ink), var(--ink) calc(100% - ${px}), transparent)`;
}

/** Overflow edge-detection container applying subtle CSS `mask-image` soft fade. */
export const ScrollShadow = forwardRef<HTMLDivElement, ScrollShadowProps>(function ScrollShadow(
  { orientation = "vertical", enabled = true, size = 24, hideScrollBar = false, className, style, onScroll, children, ...props },
  forwardedRef,
) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  const setRef = useCallback((node: HTMLDivElement | null) => {
    innerRef.current = node;
    if (typeof forwardedRef === "function") forwardedRef(node);
    else if (forwardedRef) forwardedRef.current = node;
  }, [forwardedRef]);

  const measure = useCallback(() => {
    const el = innerRef.current;
    if (!el || !enabled) {
      setEdges((prev) => (prev.start || prev.end ? { start: false, end: false } : prev));
      return;
    }
    const start = orientation === "horizontal" ? el.scrollLeft > 1 : el.scrollTop > 1;
    const end = orientation === "horizontal"
      ? el.scrollLeft + el.clientWidth < el.scrollWidth - 1
      : el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    setEdges((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, [enabled, orientation]);

  useEffect(() => {
    const el = innerRef.current;
    if (!el || !enabled) { setEdges({ start: false, end: false }); return; }
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(measure);
      observer.observe(el);
      if (el.firstElementChild) observer.observe(el.firstElementChild);
    }
    return () => { el.removeEventListener("scroll", measure); observer?.disconnect(); };
  }, [enabled, measure]);

  const mask = enabled ? buildMask(orientation, edges.start, edges.end, size) : undefined;
  const mergedStyle: CSSProperties | undefined = mask ? { ...style, maskImage: mask, WebkitMaskImage: mask } : style;

  return (
    <div
      ref={setRef}
      data-scroll-start={edges.start || undefined}
      data-scroll-end={edges.end || undefined}
      onScroll={(event) => { measure(); onScroll?.(event); }}
      style={mergedStyle}
      className={cn(
        orientation === "horizontal" ? "overflow-x-auto overflow-y-hidden" : "overflow-y-auto overflow-x-hidden",
        hideScrollBar && "[scrollbar-width:none]",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
});
