import { createContext, useContext, type ReactNode } from "react";
import { Radio as BaseRadio } from "@base-ui/react/radio";
import { RadioGroup as BaseRadioGroup } from "@base-ui/react/radio-group";
import { cn } from "../lib/cn";

export type RadioGroupVariant = "default" | "card";

export interface RadioOption {
  value: string;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}

const RadioVariantContext = createContext<RadioGroupVariant>("default");

export interface RadioItemProps {
  value: string;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  variant?: RadioGroupVariant;
  className?: string;
}

/**
 * Individual Radio option wrapping `@base-ui/react/radio`.
 * Supports clean inline rows and porcelain card-style selection rows.
 */
export function RadioItem({
  value,
  label,
  description,
  disabled = false,
  variant,
  className,
}: RadioItemProps) {
  const inheritedVariant = useContext(RadioVariantContext);
  const resolvedVariant = variant ?? inheritedVariant;

  return (
    <label
      data-silan-control="radio-item"
      className={cn(
        "group/radio cursor-pointer select-none items-start gap-2.5 transition-colors duration-fast max-sm:min-h-10",
        resolvedVariant === "card"
          ? "flex rounded-row border border-line bg-surface px-3 py-2.5 hover:border-line-strong has-[[data-checked]]:border-line-accent has-[[data-checked]]:bg-accent-tint"
          : "inline-flex max-sm:items-center",
        disabled && "cursor-not-allowed opacity-50",
        "has-[[data-disabled]]:cursor-not-allowed has-[[data-disabled]]:opacity-50",
        className,
      )}
    >
      <BaseRadio.Root
        value={value}
        disabled={disabled}
        className={cn(
          "mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface outline-none transition-colors duration-fast",
          "hover:border-ink-3 focus-visible:border-line-accent focus-visible:ring-2 focus-visible:ring-ring-accent",
          "data-[checked]:border-accent data-[checked]:bg-surface",
          "data-[disabled]:pointer-events-none",
        )}
      >
        <BaseRadio.Indicator className="flex items-center justify-center">
          <span aria-hidden="true" className="size-2 rounded-full bg-accent" />
        </BaseRadio.Indicator>
      </BaseRadio.Root>

      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            "text-ui leading-ui text-ink",
            resolvedVariant === "card" && "font-medium",
          )}
        >
          {label}
        </span>
        {description != null && (
          <span className="text-meta leading-ui text-ink-3">{description}</span>
        )}
      </span>
    </label>
  );
}

export interface RadioGroupProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  orientation?: "vertical" | "horizontal";
  variant?: RadioGroupVariant;
  ariaLabel?: string;
  name?: string;
  options?: readonly RadioOption[];
  className?: string;
  children?: ReactNode;
}

/**
 * Headless RadioGroup wrapping `@base-ui/react/radio-group`.
 * Accepts either declarative `options` or composed `<RadioItem />` children.
 */
export function RadioGroup({
  value,
  defaultValue,
  onValueChange,
  disabled = false,
  orientation = "vertical",
  variant = "default",
  ariaLabel,
  name,
  options,
  className,
  children,
}: RadioGroupProps) {
  return (
    <RadioVariantContext.Provider value={variant}>
      <BaseRadioGroup<string>
        value={value}
        defaultValue={defaultValue}
        disabled={disabled}
        name={name}
        aria-label={ariaLabel}
        aria-orientation={orientation}
        onValueChange={onValueChange ? (next) => onValueChange(next) : undefined}
        data-silan-control="radio-group"
        className={cn(
          "flex",
          orientation === "horizontal"
            ? "flex-row flex-wrap items-stretch gap-3"
            : "flex-col gap-2",
          className,
        )}
      >
        {options
          ? options.map((opt) => (
              <RadioItem
                key={opt.value}
                value={opt.value}
                label={opt.label}
                description={opt.description}
                disabled={opt.disabled}
                variant={variant}
              />
            ))
          : children}
      </BaseRadioGroup>
    </RadioVariantContext.Provider>
  );
}
