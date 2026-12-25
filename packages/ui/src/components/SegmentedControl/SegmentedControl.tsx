import type { CSSProperties, HTMLAttributes, KeyboardEvent, ReactNode, Ref } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../../foundation/index.ts";
import { RadioPrimitive } from "../../primitives/index.ts";
import styles from "./SegmentedControl.module.css";

export type SegmentedControlVariant = "floating" | "recessed";
export type SegmentedControlSize = "sm" | "md";

export interface SegmentedControlProps extends Omit<HTMLAttributes<HTMLDivElement>, "defaultValue"> {
  ref?: Ref<HTMLDivElement>;
  /** Craft 3.7.4 floating pill preferred for view switching; recessed (R8-2=R6) for compact forms. */
  variant?: SegmentedControlVariant;
  size?: SegmentedControlSize;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  readOnly?: boolean;
  name?: string;
  fullWidth?: boolean;
  "aria-label": string;
  children: ReactNode;
}

export interface SegmentedControlItemProps extends Omit<HTMLAttributes<HTMLElement>, "children"> {
  ref?: Ref<HTMLElement>;
  value: string;
  disabled?: boolean;
  children: ReactNode;
}

function SegmentedControlRoot({
  ref,
  variant = "floating",
  size = "md",
  value: controlledValue,
  defaultValue = "",
  onValueChange,
  disabled = false,
  readOnly = false,
  name,
  fullWidth = false,
  "aria-label": ariaLabel,
  className,
  onKeyDown,
  children,
  ...rest
}: SegmentedControlProps) {
  const [uncontrolled, setUncontrolled] = useState(defaultValue);
  const currentValue = controlledValue ?? uncontrolled;
  const groupRef = useRef<HTMLDivElement | null>(null);
  const [thumbRect, setThumbRect] = useState<{ x: number; w: number } | null>(null);

  const assignGroupRef = (node: HTMLDivElement | null) => {
    groupRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref && "current" in ref) ref.current = node;
  };

  const measureThumb = useCallback(() => {
    const group = groupRef.current;
    if (!group) {
      setThumbRect(null);
      return;
    }
    const active = group.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]');
    if (!active) {
      setThumbRect(null);
      return;
    }
    const pad = variant === "floating" && size !== "sm" ? 3 : 2;
    setThumbRect({
      x: Math.max(0, active.offsetLeft - pad),
      w: active.offsetWidth,
    });
  }, [variant, size]);

  useLayoutEffect(() => {
    measureThumb();
  }, [measureThumb, currentValue, children]);

  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => measureThumb()) : null;
    ro?.observe(group);
    let mounted = true;
    document.fonts?.ready?.then(() => {
      if (mounted) measureThumb();
    });
    return () => {
      mounted = false;
      ro?.disconnect();
    };
  }, [measureThumb]);

  const thumbStyle: CSSProperties | undefined = thumbRect
    ? {
        width: thumbRect.w,
        transform: `translate3d(${thumbRect.x}px, 0, 0)`,
      }
    : undefined;

  const isMeasured = Boolean(thumbRect && thumbRect.w > 0);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.key === "Home" || event.key === "End") && !disabled && !readOnly) {
      const radios = Array.from(
        groupRef.current?.querySelectorAll<HTMLElement>(
          '[role="radio"]:not([data-disabled]):not([aria-disabled="true"])',
        ) ?? [],
      );
      const target = event.key === "Home" ? radios[0] : radios[radios.length - 1];
      if (target) {
        event.preventDefault();
        target.focus();
        target.click();
      }
    }
    onKeyDown?.(event);
  };

  return (
    <RadioPrimitive.Group
      ref={assignGroupRef}
      value={controlledValue}
      defaultValue={defaultValue}
      disabled={disabled}
      readOnly={readOnly}
      name={name}
      aria-label={ariaLabel}
      data-variant={variant}
      data-size={size}
      data-measured={isMeasured ? "true" : "false"}
      onKeyDown={handleKeyDown}
      onValueChange={(next) => {
        if (typeof next === "string") {
          if (controlledValue === undefined) setUncontrolled(next);
          onValueChange?.(next);
        }
      }}
      className={cx(
        styles.root,
        variant === "floating" && styles.floating,
        size === "sm" && styles.sm,
        fullWidth && styles.fullWidth,
        className,
      )}
      {...rest}
    >
      {isMeasured ? (
        <span className={styles.thumb} style={thumbStyle} aria-hidden="true" />
      ) : null}
      {children}
    </RadioPrimitive.Group>
  );
}

function SegmentedControlItem({
  ref,
  value,
  disabled = false,
  className,
  children,
  ...rest
}: SegmentedControlItemProps) {
  return (
    <RadioPrimitive.Item
      ref={ref}
      value={value}
      disabled={disabled}
      className={cx(styles.item, className)}
      {...rest}
    >
      {children}
    </RadioPrimitive.Item>
  );
}

export const SegmentedControl = Object.assign(SegmentedControlRoot, {
  Root: SegmentedControlRoot,
  Item: SegmentedControlItem,
});
