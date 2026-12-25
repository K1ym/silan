import type {
  ChangeEvent,
  FocusEvent,
  KeyboardEvent,
  PointerEvent,
  Ref,
  TextareaHTMLAttributes,
} from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { cx } from "../../foundation/index.ts";
import { useFieldContext } from "./Field.tsx";
import styles from "./Input.module.css";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  ref?: Ref<HTMLTextAreaElement>;
  size?: "md" | "lg";
  variant?: "outline" | "subtle";
  invalid?: boolean;
  autoResize?: boolean;
  maxRows?: number;
  onValueChange?: (value: string) => void;
}

export function Textarea({
  ref,
  size = "md",
  variant = "outline",
  invalid: invalidProp,
  disabled: disabledProp,
  readOnly: readOnlyProp,
  required: requiredProp,
  id: idProp,
  "aria-describedby": ariaDescribedByProp,
  autoResize = false,
  maxRows = 8,
  value: controlledValue,
  defaultValue,
  onValueChange,
  onChange,
  className,
  ...rest
}: TextareaProps) {
  const field = useFieldContext();
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const [uncontrolled, setUncontrolled] = useState(defaultValue !== undefined ? String(defaultValue) : "");
  const [focusMode, setFocusMode] = useState<"keyboard" | "pointer">("keyboard");
  const pointerDownRef = useRef(false);

  const isControlled = controlledValue !== undefined;
  const currentValue = isControlled ? String(controlledValue) : uncontrolled;
  const invalid = invalidProp ?? field?.invalid ?? false;
  const disabled = disabledProp ?? field?.disabled ?? false;
  const readOnly = readOnlyProp ?? field?.readOnly ?? false;
  const required = requiredProp ?? field?.required ?? false;
  const id = idProp ?? field?.controlId;

  const describedByParts = [
    ariaDescribedByProp,
    field?.hasError ? field.errorId : undefined,
    field?.hasHelper ? field.helperId : undefined,
  ].filter(Boolean);
  const ariaDescribedBy = describedByParts.length > 0 ? describedByParts.join(" ") : undefined;

  const assignRef = (node: HTMLTextAreaElement | null) => {
    localRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref && "current" in ref) ref.current = node;
  };

  useLayoutEffect(() => {
    if (!autoResize || !localRef.current) return;
    const el = localRef.current;
    el.style.height = "auto";
    const lineH = 22;
    const maxPx = maxRows * lineH;
    el.style.height = `${Math.min(el.scrollHeight, maxPx)}px`;
  }, [autoResize, maxRows, currentValue]);

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const next = event.target.value;
    if (!isControlled) setUncontrolled(next);
    onValueChange?.(next);
    onChange?.(event);
  };

  const handlePointerDownCapture = (_event: PointerEvent<HTMLDivElement>) => {
    pointerDownRef.current = true;
    setFocusMode("pointer");
  };

  const handleKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      pointerDownRef.current = false;
      setFocusMode("keyboard");
    }
  };

  const handleFocusCapture = (event: FocusEvent<HTMLDivElement>) => {
    if (pointerDownRef.current) {
      setFocusMode("pointer");
      pointerDownRef.current = false;
    } else if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setFocusMode("keyboard");
    }
  };

  const handleBlurCapture = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      pointerDownRef.current = false;
      setFocusMode("keyboard");
    }
  };

  return (
    <div
      data-size={size}
      data-variant={variant}
      data-focus-mode={focusMode}
      data-invalid={invalid ? "true" : undefined}
      data-disabled={disabled ? "true" : undefined}
      data-readonly={readOnly ? "true" : undefined}
      onPointerDownCapture={handlePointerDownCapture}
      onKeyDownCapture={handleKeyDownCapture}
      onFocusCapture={handleFocusCapture}
      onBlurCapture={handleBlurCapture}
      className={cx(
        styles.wrap,
        styles.textareaWrap,
        size === "lg" && styles.lg,
        variant === "subtle" && styles.subtle,
        className,
      )}
    >
      <textarea
        ref={assignRef}
        id={id}
        value={currentValue}
        disabled={disabled}
        readOnly={readOnly}
        required={required}
        aria-invalid={invalid || undefined}
        aria-describedby={ariaDescribedBy}
        className={cx(styles.control, styles.textareaControl, autoResize && styles.autoResize)}
        onChange={handleChange}
        {...rest}
      />
    </div>
  );
}
