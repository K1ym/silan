import type {
  ChangeEvent,
  FocusEvent,
  HTMLAttributes,
  InputHTMLAttributes,
  KeyboardEvent,
  PointerEvent,
  ReactNode,
  Ref,
} from "react";
import { useRef, useState } from "react";
import { type ControlSize } from "../../foundation/index.ts";
import { cn } from "../../lib/utils.ts";
import { Icon } from "../Icon/Icon.tsx";
import { useFieldContext } from "./Field.tsx";

export type InputVariant = "outline" | "subtle";

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  ref?: Ref<HTMLInputElement>;
  size?: ControlSize;
  variant?: InputVariant;
  invalid?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
  clearable?: boolean;
  clearLabel?: string;
  onClear?: () => void;
  onValueChange?: (value: string) => void;
}

export interface InputRootProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  size?: ControlSize;
  variant?: InputVariant;
  invalid?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  children: ReactNode;
}

export interface InputSlotProps extends HTMLAttributes<HTMLSpanElement> {
  ref?: Ref<HTMLSpanElement>;
  children: ReactNode;
}

function InputRoot({
  ref,
  size = "md",
  variant = "outline",
  invalid = false,
  disabled = false,
  readOnly = false,
  className,
  onPointerDownCapture,
  onKeyDownCapture,
  onFocusCapture,
  onBlurCapture,
  children,
  ...rest
}: InputRootProps) {
  const [focusMode, setFocusMode] = useState<"keyboard" | "pointer">("keyboard");
  const pointerDownRef = useRef(false);

  const handlePointerDownCapture = (event: PointerEvent<HTMLDivElement>) => {
    pointerDownRef.current = true;
    setFocusMode("pointer");
    onPointerDownCapture?.(event);
  };

  const handleKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      pointerDownRef.current = false;
      setFocusMode("keyboard");
    }
    onKeyDownCapture?.(event);
  };

  const handleFocusCapture = (event: FocusEvent<HTMLDivElement>) => {
    if (pointerDownRef.current) {
      setFocusMode("pointer");
      pointerDownRef.current = false;
    } else if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setFocusMode("keyboard");
    }
    onFocusCapture?.(event);
  };

  const handleBlurCapture = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      pointerDownRef.current = false;
      setFocusMode("keyboard");
    }
    onBlurCapture?.(event);
  };

  return (
    <div
      ref={ref}
      data-slot="input-control"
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
        "relative inline-flex w-full items-center gap-1.5 rounded-md border text-sm text-foreground transition-shadow",
        "before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-md)-1px)]",
        variant === "outline"
          ? "border-input bg-background not-dark:bg-clip-padding shadow-xs/5 before:shadow-[0_1px_--theme(--color-black/4%)] dark:bg-input/32 dark:before:shadow-[0_-1px_--theme(--color-white/6%)]"
          : "border-transparent bg-muted/75 hover:bg-muted",
        size === "sm" && "h-7 px-2 text-xs",
        size === "md" && "h-8 px-2.5 text-sm",
        size === "lg" && "h-10 px-3 text-sm",
        "has-focus-visible:border-ring has-focus-visible:ring-[3px] has-focus-visible:ring-ring/20",
        "data-[focus-mode=pointer]:focus-within:border-ring",
        invalid && "border-destructive/60 has-focus-visible:border-destructive has-focus-visible:ring-destructive/20",
        disabled && "opacity-60 pointer-events-none",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

function InputSlot({ ref, className, children, ...rest }: InputSlotProps) {
  return (
    <span
      ref={ref}
      className={cn("inline-flex shrink-0 items-center text-muted-foreground", className)}
      {...rest}
    >
      {children}
    </span>
  );
}

function InputControl({
  ref,
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return (
    <input
      ref={ref}
      className={cn(
        "min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground/70 disabled:cursor-not-allowed",
        className,
      )}
      {...rest}
    />
  );
}

function InputComponent({
  ref,
  size = "md",
  variant = "outline",
  invalid: invalidProp,
  disabled: disabledProp,
  readOnly: readOnlyProp,
  required: requiredProp,
  id: idProp,
  "aria-describedby": ariaDescribedByProp,
  leading,
  trailing,
  clearable = false,
  clearLabel = "清空输入",
  onClear,
  onValueChange,
  onChange,
  value: controlledValue,
  defaultValue,
  className,
  ...rest
}: InputProps) {
  const field = useFieldContext();
  const localRef = useRef<HTMLInputElement | null>(null);
  const [uncontrolled, setUncontrolled] = useState(defaultValue !== undefined ? String(defaultValue) : "");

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

  const assignRef = (node: HTMLInputElement | null) => {
    localRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref && "current" in ref) ref.current = node;
  };

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const next = event.target.value;
    if (!isControlled) setUncontrolled(next);
    onValueChange?.(next);
    onChange?.(event);
  };

  const handleClear = () => {
    if (!isControlled) setUncontrolled("");
    onValueChange?.("");
    onClear?.();
    localRef.current?.focus();
  };

  const showClear = clearable && currentValue.length > 0 && !disabled && !readOnly;

  return (
    <InputRoot
      size={size}
      variant={variant}
      invalid={invalid}
      disabled={disabled}
      readOnly={readOnly}
      className={className}
    >
      {leading ? <InputSlot>{leading}</InputSlot> : null}
      <InputControl
        ref={assignRef}
        id={id}
        value={currentValue}
        disabled={disabled}
        readOnly={readOnly}
        required={required}
        aria-invalid={invalid || undefined}
        aria-describedby={ariaDescribedBy}
        onChange={handleChange}
        {...rest}
      />
      {showClear ? (
        <button
          type="button"
          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          aria-label={clearLabel}
          onClick={handleClear}
        >
          <Icon name="x" size="xs" />
        </button>
      ) : trailing ? (
        <InputSlot>{trailing}</InputSlot>
      ) : null}
    </InputRoot>
  );
}

export const Input = Object.assign(InputComponent, {
  Root: InputRoot,
  Leading: InputSlot,
  Control: InputControl,
  Trailing: InputSlot,
});
