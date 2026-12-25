import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../../foundation/index.ts";
import styles from "./SegmentedControl.module.css";

export type SegmentedControlVariant = "floating" | "recessed";
export type SegmentedControlSize = "sm" | "md";

export interface SegmentedControlProps {
  /** Craft 3.7.4 floating pill preferred for view switching; recessed (R8-2=R6) for compact forms. */
  variant?: SegmentedControlVariant;
  size?: SegmentedControlSize;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  fullWidth?: boolean;
  "aria-label": string;
  className?: string;
  children: ReactNode;
}

export interface SegmentedControlItemProps {
  value: string;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

interface SegmentedCtx {
  value: string;
  select: (next: string) => void;
  register: (value: string, el: HTMLButtonElement | null, disabled: boolean) => void;
  moveBy: (currentValue: string, delta: number | "first" | "last") => void;
}

const SegmentedContext = createContext<SegmentedCtx | null>(null);

function SegmentedControlRoot({
  variant = "floating",
  size = "md",
  value: controlledValue,
  defaultValue = "",
  onValueChange,
  fullWidth = false,
  "aria-label": ariaLabel,
  className,
  children,
}: SegmentedControlProps) {
  const [uncontrolled, setUncontrolled] = useState(defaultValue);
  const currentValue = controlledValue ?? uncontrolled;
  const itemsRef = useRef<Array<{ value: string; el: HTMLButtonElement; disabled: boolean }>>([]);
  const [thumbRect, setThumbRect] = useState<{ x: number; w: number } | null>(null);

  const select = useCallback(
    (next: string) => {
      if (controlledValue === undefined) setUncontrolled(next);
      onValueChange?.(next);
    },
    [controlledValue, onValueChange],
  );

  const measureThumb = useCallback(() => {
    const active = itemsRef.current.find((item) => item.value === currentValue);
    if (!active) {
      setThumbRect(null);
      return;
    }
    const pad = variant === "floating" ? 3 : 2;
    setThumbRect({
      x: Math.max(0, active.el.offsetLeft - pad),
      w: active.el.offsetWidth,
    });
  }, [currentValue, variant]);

  const register = useCallback((val: string, el: HTMLButtonElement | null, disabled: boolean) => {
    const list = itemsRef.current.filter((entry) => entry.value !== val);
    if (el) {
      list.push({ value: val, el, disabled });
      list.sort((a, b) => {
        const pos = a.el.compareDocumentPosition(b.el);
        return pos & 4 ? -1 : 1;
      });
    }
    itemsRef.current = list;
  }, []);

  const moveBy = useCallback(
    (curVal: string, delta: number | "first" | "last") => {
      const enabled = itemsRef.current.filter((item) => !item.disabled);
      if (enabled.length === 0) return;
      const curIdx = enabled.findIndex((item) => item.value === curVal);
      let nextIdx = 0;
      if (delta === "first") nextIdx = 0;
      else if (delta === "last") nextIdx = enabled.length - 1;
      else nextIdx = (curIdx + delta + enabled.length) % enabled.length;
      const target = enabled[nextIdx];
      if (!target) return;
      target.el.focus();
      select(target.value);
    },
    [select],
  );

  useLayoutEffect(() => {
    measureThumb();
  }, [measureThumb, children]);

  const thumbStyle: CSSProperties | undefined = thumbRect
    ? {
        width: thumbRect.w,
        transform: `translate3d(${thumbRect.x}px, 0, 0)`,
      }
    : undefined;

  const isMeasured = Boolean(thumbRect && thumbRect.w > 0);

  return (
    <SegmentedContext.Provider value={{ value: currentValue, select, register, moveBy }}>
      <div
        role="radiogroup"
        aria-label={ariaLabel}
        data-variant={variant}
        data-size={size}
        data-measured={isMeasured ? "true" : "false"}
        className={cx(
          styles.root,
          variant === "floating" && styles.floating,
          size === "sm" && styles.sm,
          fullWidth && styles.fullWidth,
          className,
        )}
      >
        {isMeasured ? (
          <span className={styles.thumb} style={thumbStyle} aria-hidden="true" />
        ) : null}
        {children}
      </div>
    </SegmentedContext.Provider>
  );
}

function SegmentedControlItem({ value, disabled = false, className, children }: SegmentedControlItemProps) {
  const ctx = useContext(SegmentedContext);
  if (!ctx) {
    throw new Error("SegmentedControl.Item must be rendered inside SegmentedControl.Root");
  }
  const checked = ctx.value === value;

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      ctx.moveBy(value, 1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      ctx.moveBy(value, -1);
    } else if (event.key === "Home") {
      event.preventDefault();
      ctx.moveBy(value, "first");
    } else if (event.key === "End") {
      event.preventDefault();
      ctx.moveBy(value, "last");
    }
  };

  return (
    <button
      ref={(el) => ctx.register(value, el, disabled)}
      type="button"
      role="radio"
      aria-checked={checked}
      tabIndex={checked ? 0 : -1}
      disabled={disabled}
      data-state={checked ? "active" : "inactive"}
      className={cx(styles.item, className)}
      onClick={() => {
        if (!disabled) ctx.select(value);
      }}
      onKeyDown={handleKeyDown}
    >
      {children}
    </button>
  );
}

export const SegmentedControl = Object.assign(SegmentedControlRoot, {
  Root: SegmentedControlRoot,
  Item: SegmentedControlItem,
});
