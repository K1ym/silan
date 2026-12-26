import type { HTMLAttributes, ReactNode, Ref } from "react";
import { useId } from "react";
import { cn } from "../../lib/utils.ts";
import { CheckboxPrimitive } from "../../primitives/index.ts";
import { Icon } from "../Icon/Icon.tsx";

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
      className={cn(
        "relative inline-flex shrink-0 cursor-pointer items-center justify-center border border-input bg-background not-dark:bg-clip-padding shadow-xs/5 outline-none transition-shadow",
        "before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-xs)-1px)] before:shadow-[0_1px_--theme(--color-black/4%)]",
        "dark:bg-input/32 dark:before:shadow-[0_-1px_--theme(--color-white/6%)]",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
        "disabled:cursor-not-allowed disabled:opacity-55",
        size === "lg" ? "size-5" : "size-4",
        shape === "circle" ? "rounded-full before:rounded-full" : "rounded-xs",
        tone === "accent"
          ? "data-checked:border-brand data-checked:bg-brand data-checked:text-brand-foreground data-indeterminate:border-brand data-indeterminate:bg-brand data-indeterminate:text-brand-foreground"
          : "data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground data-indeterminate:border-primary data-indeterminate:bg-primary data-indeterminate:text-primary-foreground",
        invalid && "border-destructive",
        !label && className,
      )}
      {...rest}
    >
      <CheckboxPrimitive.Indicator
        className="flex items-center justify-center text-current"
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
    <div
      className={cn(
        "inline-flex items-center gap-2 text-sm text-foreground",
        indent && "pl-6",
        disabled && "opacity-60 cursor-not-allowed",
        className,
      )}
    >
      {control}
      <label id={labelId} htmlFor={controlId} className="cursor-pointer select-none leading-snug">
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
      className={cn("flex flex-col gap-2", className)}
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
