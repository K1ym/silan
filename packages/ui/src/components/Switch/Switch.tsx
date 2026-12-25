import type { HTMLAttributes, ReactNode, Ref } from "react";
import { useId } from "react";
import { cx } from "../../foundation/index.ts";
import { SwitchPrimitive } from "../../primitives/index.ts";
import styles from "./Switch.module.css";

export type SwitchSize = "sm" | "md";

export interface SwitchProps extends Omit<HTMLAttributes<HTMLElement>, "onChange" | "defaultChecked"> {
  ref?: Ref<HTMLElement>;
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  size?: SwitchSize;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  name?: string;
  id?: string;
  label?: ReactNode;
  description?: ReactNode;
  "aria-label"?: string;
}

export function Switch({
  ref,
  checked,
  defaultChecked,
  onCheckedChange,
  size = "md",
  disabled = false,
  readOnly = false,
  required = false,
  name,
  id,
  label,
  description,
  "aria-label": ariaLabel,
  className,
  ...rest
}: SwitchProps) {
  const autoId = useId();
  const controlId = id ?? `silan-switch-${autoId}`;
  const labelId = label ? `${controlId}-label` : undefined;

  const control = (
    <SwitchPrimitive.Root
      ref={ref}
      id={controlId}
      name={name}
      checked={checked}
      defaultChecked={defaultChecked}
      disabled={disabled}
      readOnly={readOnly}
      required={required}
      aria-label={!label ? ariaLabel : undefined}
      aria-labelledby={labelId}
      onCheckedChange={(next) => onCheckedChange?.(next)}
      className={cx(styles.root, size === "sm" && styles.sm, !label && className)}
      {...rest}
    >
      <SwitchPrimitive.Thumb className={styles.thumb} />
    </SwitchPrimitive.Root>
  );

  if (!label) return control;

  return (
    <div className={cx(styles.label, disabled && styles.labelDisabled, className)}>
      {control}
      <label id={labelId} htmlFor={controlId} className={styles.textGroup}>
        <span>{label}</span>
        {description ? <span className={styles.description}>{description}</span> : null}
      </label>
    </div>
  );
}
