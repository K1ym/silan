import { useId } from "react";
import { cn } from "../../lib/cn.ts";
import {
  BaseCombobox,
  type BaseComboboxOption,
  type BaseComboboxOptionInput,
} from "../../primitives/BaseCombobox.tsx";
import { Icon, type IconName } from "../Icon/Icon.tsx";

export type ComboboxOption = BaseComboboxOption;
export type ComboboxOptionInput = BaseComboboxOptionInput;
export type ComboboxVariant = "recessed" | "surface";
export type ComboboxSize = "sm" | "md";

export interface ComboboxProps {
  readonly value?: string;
  readonly defaultValue?: string;
  readonly onValueChange?: (value: string) => void;
  readonly options: readonly ComboboxOptionInput[];
  readonly allowCustomValue?: boolean;
  readonly variant?: ComboboxVariant;
  readonly size?: ComboboxSize;
  readonly prefixIcon?: IconName;
  readonly clearable?: boolean;
  readonly label?: string;
  readonly hint?: string;
  readonly error?: string;
  readonly placeholder?: string;
  readonly emptyMessage?: string;
  readonly ariaLabel?: string;
  readonly id?: string;
  readonly name?: string;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly inputClassName?: string;
}

export function Combobox({
  value,
  defaultValue,
  onValueChange,
  options,
  allowCustomValue = true,
  variant = "surface",
  size = "sm",
  prefixIcon,
  clearable = false,
  label,
  hint,
  error,
  placeholder,
  emptyMessage,
  ariaLabel,
  id,
  name,
  disabled = false,
  className,
  inputClassName,
}: ComboboxProps) {
  const autoId = useId();
  const fieldId = id ?? autoId;

  return (
    <div className={cn("w-full space-y-1.5", className)}>
      {label ? (
        <label
          htmlFor={fieldId}
          className="block text-caption font-medium text-ink-secondary select-none"
        >
          {label}
        </label>
      ) : null}

      <BaseCombobox
        id={fieldId}
        name={name}
        value={value}
        defaultValue={defaultValue}
        onValueChange={onValueChange}
        options={options}
        allowCustomValue={allowCustomValue}
        placeholder={placeholder}
        emptyMessage={emptyMessage}
        ariaLabel={ariaLabel ?? label}
        disabled={disabled}
        clearable={clearable}
        leading={prefixIcon ? <Icon name={prefixIcon} size="sm" /> : undefined}
        className={cn(
          variant === "recessed" && "bg-recessed border-hairline",
          variant === "surface" && "bg-surface border-subtle",
          size === "sm" ? "h-8 px-2.5" : "h-9 px-3",
          error && "border-danger focus-within:border-danger",
        )}
        inputClassName={inputClassName}
      />

      {error ? (
        <p role="alert" className="text-micro text-danger">
          {error}
        </p>
      ) : hint ? (
        <p className="text-micro text-ink-muted">{hint}</p>
      ) : null}
    </div>
  );
}
