import type { ChangeEvent, InputHTMLAttributes, ReactNode, Ref } from "react";
import { useRef, useState } from "react";
import { type ControlSize, cx } from "../../foundation/index.ts";
import { Icon } from "../Icon/Icon.tsx";
import { useFieldContext } from "./Field.tsx";
import styles from "./Input.module.css";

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

export interface InputRootProps {
  size?: ControlSize;
  variant?: InputVariant;
  invalid?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  className?: string;
  children: ReactNode;
}

export interface InputSlotProps {
  className?: string;
  children: ReactNode;
}

function InputRoot({
  size = "md",
  variant = "outline",
  invalid = false,
  disabled = false,
  readOnly = false,
  className,
  children,
}: InputRootProps) {
  return (
    <div
      data-size={size}
      data-variant={variant}
      data-invalid={invalid ? "true" : undefined}
      data-disabled={disabled ? "true" : undefined}
      data-readonly={readOnly ? "true" : undefined}
      className={cx(
        styles.wrap,
        size === "sm" && styles.sm,
        size === "lg" && styles.lg,
        variant === "subtle" && styles.subtle,
        className,
      )}
    >
      {children}
    </div>
  );
}

function InputSlot({ className, children }: InputSlotProps) {
  return <span className={cx(styles.slot, className)}>{children}</span>;
}

function InputControl({
  ref,
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return <input ref={ref} className={cx(styles.control, className)} {...rest} />;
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
    invalid ? field?.errorId : field?.helperId,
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
          className={styles.clearBtn}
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
