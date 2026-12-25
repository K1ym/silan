import type { HTMLAttributes, ReactNode, Ref } from "react";
import { useId } from "react";
import { cx } from "../../foundation/index.ts";
import { CheckboxPrimitive } from "../../primitives/index.ts";
import { Icon } from "../Icon/Icon.tsx";
import styles from "./Checkbox.module.css";

export type CheckboxSize = "md" | "lg";
export type CheckboxShape = "default" | "circle";
export type CheckboxTone = "accent" | "neutral";

export interface CheckboxProps extends Omit<HTMLAttributes<HTMLElement>, "onChange" | "defaultChecked"> {
  ref?: Ref<HTMLElement>;
  checked?: boolean;
  defaultChecked?: boolean;
  indeterminate?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  size?: CheckboxSize;
  shape?: CheckboxShape;
  tone?: CheckboxTone;
  invalid?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  parent?: boolean;
  value?: string;
  name?: string;
  id?: string;
  indent?: boolean;
  label?: ReactNode;
  "aria-label"?: string;
}

export interface CheckboxGroupProps extends Omit<HTMLAttributes<HTMLDivElement>, "defaultValue"> {
  ref?: Ref<HTMLDivElement>;
  value?: string[];
  defaultValue?: string[];
  onValueChange?: (value: string[]) => void;
  allValues?: string[];
  disabled?: boolean;
  children: ReactNode;
}

function CheckboxRoot({
  ref,
  checked,
  defaultChecked,
  indeterminate = false,
  onCheckedChange,
  size = "md",
  shape = "default",
  tone = "accent",
  invalid = false,
  disabled = false,
  readOnly = false,
  required = false,
  parent = false,
  value,
  name,
  id,
  indent = false,
  label,
  "aria-label": ariaLabel,
  className,
  ...rest
}: CheckboxProps) {
  const autoId = useId();
  const controlId = id ?? `silan-checkbox-${autoId}`;
  const labelId = label ? `${controlId}-label` : undefined;

  const control = (
    <CheckboxPrimitive.Root
      ref={ref}
      id={controlId}
      name={name}
      value={value}
      parent={parent}
      checked={checked}
      defaultChecked={defaultChecked}
      indeterminate={indeterminate}
      disabled={disabled}
      readOnly={readOnly}
      required={required}
      aria-label={!label ? ariaLabel : undefined}
      aria-labelledby={labelId}
      aria-invalid={invalid || undefined}
      data-invalid={invalid ? "true" : undefined}
      onCheckedChange={(next) => onCheckedChange?.(next)}
      className={cx(
        styles.box,
        size === "lg" && styles.lg,
        shape === "circle" && styles.circle,
        tone === "neutral" && styles.neutral,
        !label && className,
      )}
      {...rest}
    >
      <CheckboxPrimitive.Indicator
        className={styles.indicator}
        render={(props, state) => (
          <span {...props}>
            {state.indeterminate ? (
              <Icon name="minus" size="xs" />
            ) : state.checked ? (
              <Icon name="check" size="xs" />
            ) : null}
          </span>
        )}
      />
    </CheckboxPrimitive.Root>
  );

  if (!label) return control;

  return (
    <div className={cx(styles.row, indent && styles.indent, disabled && styles.disabledRow, className)}>
      {control}
      <label id={labelId} htmlFor={controlId}>
        {label}
      </label>
    </div>
  );
}

function CheckboxGroup({
  ref,
  value,
  defaultValue,
  onValueChange,
  allValues,
  disabled = false,
  className,
  children,
  ...rest
}: CheckboxGroupProps) {
  return (
    <CheckboxPrimitive.Group
      ref={ref}
      value={value}
      defaultValue={defaultValue}
      allValues={allValues}
      disabled={disabled}
      onValueChange={(next) => onValueChange?.(next)}
      className={cx(styles.group, className)}
      {...rest}
    >
      {children}
    </CheckboxPrimitive.Group>
  );
}

export const Checkbox = Object.assign(CheckboxRoot, {
  Root: CheckboxRoot,
  Group: CheckboxGroup,
});
