import type { HTMLAttributes, LabelHTMLAttributes, ReactNode, Ref } from "react";
import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useState } from "react";
import { cn } from "../../lib/utils.ts";
import { Icon } from "../Icon/Icon.tsx";

export interface FieldContextValue {
  controlId: string;
  helperId: string;
  errorId: string;
  hasHelper: boolean;
  hasError: boolean;
  registerHelper: () => () => void;
  registerError: () => () => void;
  invalid: boolean;
  disabled: boolean;
  readOnly: boolean;
  required: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

export function useFieldContext(): FieldContextValue | null {
  return useContext(FieldContext);
}

export interface FieldProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  id?: string;
  invalid?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  children: ReactNode;
}

export interface FieldLabelProps extends LabelHTMLAttributes<HTMLLabelElement> {
  ref?: Ref<HTMLLabelElement>;
  optionalLabel?: string;
  children: ReactNode;
}

export interface FieldMessageProps extends HTMLAttributes<HTMLSpanElement> {
  ref?: Ref<HTMLSpanElement>;
  children: ReactNode;
}

export interface FieldCounterProps extends HTMLAttributes<HTMLSpanElement> {
  ref?: Ref<HTMLSpanElement>;
  current: number;
  max: number;
}

export interface FieldFooterProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

function FieldRoot({
  ref,
  id,
  invalid = false,
  disabled = false,
  readOnly = false,
  required = false,
  className,
  children,
  ...rest
}: FieldProps) {
  const autoId = useId();
  const controlId = id ?? `silan-field-${autoId}`;
  const helperId = `${controlId}-helper`;
  const errorId = `${controlId}-error`;
  const [helperCount, setHelperCount] = useState(0);
  const [errorCount, setErrorCount] = useState(0);

  const registerHelper = useCallback(() => {
    setHelperCount((c) => c + 1);
    return () => setHelperCount((c) => Math.max(0, c - 1));
  }, []);

  const registerError = useCallback(() => {
    setErrorCount((c) => c + 1);
    return () => setErrorCount((c) => Math.max(0, c - 1));
  }, []);

  const ctxValue = useMemo<FieldContextValue>(
    () => ({
      controlId,
      helperId,
      errorId,
      hasHelper: helperCount > 0,
      hasError: errorCount > 0,
      registerHelper,
      registerError,
      invalid,
      disabled,
      readOnly,
      required,
    }),
    [controlId, helperId, errorId, helperCount, errorCount, registerHelper, registerError, invalid, disabled, readOnly, required],
  );

  return (
    <FieldContext.Provider value={ctxValue}>
      <div
        ref={ref}
        className={cn("flex flex-col gap-1.5", className)}
        data-invalid={invalid ? "true" : undefined}
        data-disabled={disabled ? "true" : undefined}
        {...rest}
      >
        {children}
      </div>
    </FieldContext.Provider>
  );
}

function FieldLabel({ ref, optionalLabel, htmlFor, className, children, ...rest }: FieldLabelProps) {
  const ctx = useFieldContext();
  return (
    <div className="flex items-center justify-between gap-2">
      <label
        ref={ref}
        htmlFor={htmlFor ?? ctx?.controlId}
        className={cn("inline-flex items-center gap-1.5 text-sm font-medium text-foreground", className)}
        {...rest}
      >
        {children}
        {optionalLabel ? <span className="text-xs font-normal text-muted-foreground">{optionalLabel}</span> : null}
      </label>
    </div>
  );
}

function FieldFooter({ ref, className, children, ...rest }: FieldFooterProps) {
  return (
    <div ref={ref} className={cn("flex items-center justify-between gap-2 text-xs", className)} {...rest}>
      {children}
    </div>
  );
}

function FieldHelper({ ref, id, className, children, ...rest }: FieldMessageProps) {
  const ctx = useFieldContext();
  useLayoutEffect(() => ctx?.registerHelper(), [ctx?.registerHelper]);
  return (
    <span ref={ref} id={id ?? ctx?.helperId} className={cn("text-xs text-muted-foreground", className)} {...rest}>
      {children}
    </span>
  );
}

function FieldError({ ref, id, className, children, ...rest }: FieldMessageProps) {
  const ctx = useFieldContext();
  useLayoutEffect(() => ctx?.registerError(), [ctx?.registerError]);
  return (
    <span
      ref={ref}
      id={id ?? ctx?.errorId}
      role="alert"
      className={cn("inline-flex items-center gap-1 text-xs font-medium text-destructive-foreground", className)}
      {...rest}
    >
      <Icon name="alert-circle" size="xs" />
      <span>{children}</span>
    </span>
  );
}

function FieldCounter({ ref, current, max, className, ...rest }: FieldCounterProps) {
  const ratio = max > 0 ? current / max : 0;
  const isOver = current > max;
  const isWarn = !isOver && ratio >= 0.9;
  return (
    <span
      ref={ref}
      className={cn(
        "ml-auto text-xs tabular-nums text-muted-foreground",
        isWarn && "text-warning-foreground",
        isOver && "font-medium text-destructive-foreground",
        className,
      )}
      aria-live="polite"
      {...rest}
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
