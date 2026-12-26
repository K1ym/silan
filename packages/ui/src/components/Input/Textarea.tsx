import type {
  ChangeEvent,
  FocusEvent,
  KeyboardEvent,
  PointerEvent,
  Ref,
  TextareaHTMLAttributes,
} from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "../../lib/utils.ts";
import { useFieldContext } from "./Field.tsx";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  ref?: Ref<HTMLTextAreaElement>;
  size?: "md" | "lg";
  variant?: "outline" | "subtle" | "plain";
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
      data-slot="textarea-control"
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
      className={cn(
        "relative inline-flex w-full text-sm text-foreground transition-shadow",
        variant !== "plain" &&
          "rounded-lg border before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-lg)-1px)] has-focus-visible:border-ring has-focus-visible:ring-[3px] has-focus-visible:ring-ring/20",
        variant === "outline"
          ? "border-input bg-background not-dark:bg-clip-padding shadow-xs/5 before:shadow-[0_1px_--theme(--color-black/4%)] dark:bg-input/32 dark:before:shadow-[0_-1px_--theme(--color-white/6%)]"
          : variant === "subtle"
            ? "border-transparent bg-muted/75 hover:bg-muted"
            : "border-0 bg-transparent shadow-none",
        invalid && "border-destructive/60 has-focus-visible:border-destructive has-focus-visible:ring-destructive/20",
        disabled && "opacity-60 pointer-events-none",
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
        className={cn(
          "min-h-16 w-full rounded-[inherit] bg-transparent text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/70",
          variant === "plain" ? "px-0 py-1" : "px-3 py-2",
          size === "lg" && (variant === "plain" ? "min-h-24 px-0 py-1.5" : "min-h-24 px-3.5 py-2.5"),
          autoResize && "resize-none overflow-y-auto",
        )}
        onChange={handleChange}
        {...rest}
      />
    </div>
  );
}
