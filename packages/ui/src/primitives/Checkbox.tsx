import { createElement, type ReactNode } from "react";
import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { CheckboxGroup as BaseCheckboxGroup } from "@base-ui/react/checkbox-group";
import { Check, Minus } from "../icons";
import { cn } from "../lib/cn";

export interface CheckboxProps {
  checked?: boolean;
  defaultChecked?: boolean;
  indeterminate?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  label?: ReactNode;
  description?: ReactNode;
  name?: string;
  value?: string;
  parent?: boolean;
  id?: string;
  ariaLabel?: string;
  className?: string;
}

/**
 * Unified Silan Checkbox primitive wrapping `@base-ui/react/checkbox`.
 * Renders a crisp 16px architectural badge square with cobalt checked/indeterminate fill.
 */
export function Checkbox({
  checked,
  defaultChecked,
  indeterminate,
  onCheckedChange,
  disabled = false,
  label,
  description,
  name,
  value,
  parent,
  id,
  ariaLabel,
  className,
}: CheckboxProps) {
  const control = (
    <BaseCheckbox.Root
      id={id}
      name={name}
      value={value}
      parent={parent}
      checked={checked}
      defaultChecked={defaultChecked}
      indeterminate={indeterminate}
      disabled={disabled}
      aria-label={label ? undefined : ariaLabel}
      data-silan-control="checkbox"
      onCheckedChange={onCheckedChange ? (next) => onCheckedChange(next) : undefined}
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-badge border border-line-strong bg-surface text-page outline-none transition-colors duration-fast",
        "hover:border-ink-3 focus-visible:border-line-accent focus-visible:ring-2 focus-visible:ring-ring-accent",
        "data-[checked]:border-accent data-[checked]:bg-accent data-[checked]:text-page",
        "data-[indeterminate]:border-accent data-[indeterminate]:bg-accent data-[indeterminate]:text-page",
        "data-[disabled]:pointer-events-none data-[disabled]:opacity-45",
        (label || description) && "mt-0.5",
        !label && !description && className,
      )}
    >
      <BaseCheckbox.Indicator
        className="inline-flex items-center justify-center"
        render={(props, state) =>
          createElement(
            "span",
            props as Record<string, unknown>,
            state.indeterminate ? (
              <Minus size={11} weight="bold" aria-hidden="true" />
            ) : (
              <Check size={11} weight="bold" aria-hidden="true" />
            ),
          )
        }
      />
    </BaseCheckbox.Root>
  );

  if (!label && !description) {
    return control;
  }

  return (
    <label
      className={cn(
        "inline-flex cursor-pointer select-none items-start gap-2.5 max-sm:min-h-10 max-sm:items-center",
        disabled && "cursor-not-allowed opacity-50",
        className,
      )}
    >
      {control}
      <span className="flex min-w-0 flex-col gap-0.5">
        {label != null && <span className="text-ui leading-ui text-ink">{label}</span>}
        {description != null && (
          <span className="text-meta leading-ui text-ink-3">{description}</span>
        )}
      </span>
    </label>
  );
}

export interface CheckboxGroupProps {
  value?: readonly string[];
  defaultValue?: readonly string[];
  onValueChange?: (value: string[]) => void;
  allValues?: readonly string[];
  disabled?: boolean;
  orientation?: "vertical" | "horizontal";
  ariaLabel?: string;
  className?: string;
  children?: ReactNode;
}

/**
 * Headless CheckboxGroup wrapper coordinating shared multi-value state
 * and optional parent select-all checkboxes via `@base-ui/react/checkbox-group`.
 */
export function CheckboxGroup({
  value,
  defaultValue,
  onValueChange,
  allValues,
  disabled = false,
  orientation = "vertical",
  ariaLabel,
  className,
  children,
}: CheckboxGroupProps) {
  return (
    <BaseCheckboxGroup
      role="group"
      aria-label={ariaLabel}
      value={value ? [...value] : undefined}
      defaultValue={defaultValue ? [...defaultValue] : undefined}
      allValues={allValues ? [...allValues] : undefined}
      disabled={disabled}
      onValueChange={onValueChange ? (next) => onValueChange(next) : undefined}
      data-silan-control="checkbox-group"
      className={cn(
        "flex",
        orientation === "horizontal" ? "flex-row flex-wrap items-center gap-4" : "flex-col gap-2",
        className,
      )}
    >
      {children}
    </BaseCheckboxGroup>
  );
}
