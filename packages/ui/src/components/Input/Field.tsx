import type { ReactNode } from "react";
import { createContext, useContext, useId } from "react";
import { cx } from "../../foundation/index.ts";
import { Icon } from "../Icon/Icon.tsx";
import styles from "./Input.module.css";

export interface FieldContextValue {
  controlId: string;
  helperId: string;
  errorId: string;
  invalid: boolean;
  disabled: boolean;
  readOnly: boolean;
  required: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

export function useFieldContext(): FieldContextValue | null {
  return useContext(FieldContext);
}

export interface FieldProps {
  id?: string;
  invalid?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  className?: string;
  children: ReactNode;
}

export interface FieldLabelProps {
  optionalLabel?: string;
  htmlFor?: string;
  className?: string;
  children: ReactNode;
}

export interface FieldMessageProps {
  className?: string;
  children: ReactNode;
}

export interface FieldCounterProps {
  current: number;
  max: number;
  className?: string;
}

export interface FieldFooterProps {
  className?: string;
  children: ReactNode;
}

function FieldRoot({
  id,
  invalid = false,
  disabled = false,
  readOnly = false,
  required = false,
  className,
  children,
}: FieldProps) {
  const autoId = useId();
  const controlId = id ?? `silan-field-${autoId}`;
  const helperId = `${controlId}-helper`;
  const errorId = `${controlId}-error`;

  return (
    <FieldContext.Provider value={{ controlId, helperId, errorId, invalid, disabled, readOnly, required }}>
      <div
        className={cx(styles.field, className)}
        data-invalid={invalid ? "true" : undefined}
        data-disabled={disabled ? "true" : undefined}
      >
        {children}
      </div>
    </FieldContext.Provider>
  );
}

function FieldLabel({ optionalLabel, htmlFor, className, children }: FieldLabelProps) {
  const ctx = useFieldContext();
  return (
    <div className={styles.fieldTop}>
      <label htmlFor={htmlFor ?? ctx?.controlId} className={cx(styles.label, className)}>
        {children}
        {optionalLabel ? <span className={styles.optional}>{optionalLabel}</span> : null}
      </label>
    </div>
  );
}

function FieldFooter({ className, children }: FieldFooterProps) {
  return <div className={cx(styles.foot, className)}>{children}</div>;
}

function FieldHelper({ className, children }: FieldMessageProps) {
  const ctx = useFieldContext();
  return (
    <span id={ctx?.helperId} className={cx(styles.helper, className)}>
      {children}
    </span>
  );
}

function FieldError({ className, children }: FieldMessageProps) {
  const ctx = useFieldContext();
  return (
    <span id={ctx?.errorId} role="alert" className={cx(styles.error, className)}>
      <Icon name="alert-circle" size="xs" />
      <span>{children}</span>
    </span>
  );
}

function FieldCounter({ current, max, className }: FieldCounterProps) {
  const ratio = max > 0 ? current / max : 0;
  const isOver = current > max;
  const isWarn = !isOver && ratio >= 0.9;
  return (
    <span
      className={cx(styles.counter, isWarn && styles.counterWarn, isOver && styles.counterOver, className)}
      aria-live="polite"
    >
      {current}/{max}
    </span>
  );
}

export const Field = Object.assign(FieldRoot, {
  Root: FieldRoot,
  Label: FieldLabel,
  Footer: FieldFooter,
  Helper: FieldHelper,
  Error: FieldError,
  Counter: FieldCounter,
});
