import { useMemo, useState, type ReactNode } from "react";
import { Combobox as BaseUiCombobox } from "@base-ui/react/combobox";
import { Check, ChevronDown, X } from "lucide-react";
import { cn } from "../lib/cn.ts";

export interface BaseComboboxOption {
  readonly value: string;
  readonly label?: string;
  readonly description?: string;
}

export type BaseComboboxOptionInput = BaseComboboxOption | string;

export interface BaseComboboxProps {
  readonly value?: string;
  readonly defaultValue?: string;
  readonly onValueChange?: (value: string) => void;
  readonly options: readonly BaseComboboxOptionInput[];
  readonly allowCustomValue?: boolean;
  readonly placeholder?: string;
  readonly emptyMessage?: string;
  readonly ariaLabel?: string;
  readonly id?: string;
  readonly name?: string;
  readonly disabled?: boolean;
  readonly clearable?: boolean;
  readonly leading?: ReactNode;
  readonly className?: string;
  readonly inputClassName?: string;
  readonly popupClassName?: string;
}

function normalizeOptions(options: readonly BaseComboboxOptionInput[]): BaseComboboxOption[] {
  return options.map((opt) =>
    typeof opt === "string"
      ? { value: opt, label: opt }
      : { value: opt.value, label: opt.label ?? opt.value, description: opt.description },
  );
}

export function BaseCombobox({
  value,
  defaultValue = "",
  onValueChange,
  options,
  allowCustomValue = true,
  placeholder = "输入或选择…",
  emptyMessage = "无匹配建议",
  ariaLabel,
  id,
  name,
  disabled = false,
  clearable = false,
  leading,
  className,
  inputClassName,
  popupClassName,
}: BaseComboboxProps) {
  const normalized = useMemo(() => normalizeOptions(options), [options]);
  const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue);
  const currentValue = value !== undefined ? value : uncontrolledValue;
  const [strictQuery, setStrictQuery] = useState<string | null>(null);

  const commitValue = (next: string) => {
    if (value === undefined) setUncontrolledValue(next);
    onValueChange?.(next);
  };

  const matchedOption = useMemo(
    () => normalized.find((opt) => opt.value === currentValue) ?? null,
    [normalized, currentValue],
  );

  const displayedInputValue = allowCustomValue
    ? currentValue
    : strictQuery !== null
      ? strictQuery
      : (matchedOption?.label ?? currentValue);

  const filterOption = (item: BaseComboboxOption, query: string): boolean => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const label = (item.label ?? item.value).toLowerCase();
    const desc = (item.description ?? "").toLowerCase();
    return (
      item.value.toLowerCase().includes(q) ||
      label.includes(q) ||
      desc.includes(q)
    );
  };

  return (
    <BaseUiCombobox.Root<BaseComboboxOption>
      items={normalized}
      value={matchedOption}
      inputValue={displayedInputValue}
      disabled={disabled}
      name={name}
      id={id}
      filter={filterOption}
      itemToStringLabel={(item) => (allowCustomValue ? item.value : (item.label ?? item.value))}
      itemToStringValue={(item) => item.value}
      isItemEqualToValue={(a, b) => a.value === b.value}
      onOpenChange={(open) => {
        if (!open && !allowCustomValue) {
          setStrictQuery(null);
        }
      }}
      onValueChange={(next) => {
        if (next) {
          setStrictQuery(null);
          commitValue(next.value);
        }
      }}
      onInputValueChange={(nextInput, details) => {
        if (details.reason === "item-press") return;
        if (allowCustomValue) {
          commitValue(nextInput);
        } else {
          setStrictQuery(nextInput);
          if (details.reason === "input-clear" || nextInput === "") {
            commitValue("");
          }
        }
      }}
    >
      <BaseUiCombobox.InputGroup
        className={cn(
          "relative flex items-center w-full h-10 rounded-control bg-recessed border border-hairline px-3 gap-2 transition-colors",
          "focus-within:border-accent focus-within:bg-surface",
          disabled && "opacity-50 cursor-not-allowed",
          className,
        )}
      >
        {leading ? <span className="shrink-0 text-ink-muted flex items-center">{leading}</span> : null}
        <BaseUiCombobox.Input
          aria-label={ariaLabel}
          placeholder={placeholder}
          disabled={disabled}
          className={cn(
            "flex-1 min-w-0 bg-transparent text-caption text-ink placeholder:text-ink-muted outline-none",
            inputClassName,
          )}
        />
        {clearable && currentValue.length > 0 && !disabled ? (
          <button
            type="button"
            aria-label="清空输入"
            onClick={() => {
              setStrictQuery(null);
              commitValue("");
            }}
            className="shrink-0 size-5 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
          >
            <X size={13} strokeWidth={1.75} />
          </button>
        ) : null}
        <BaseUiCombobox.Trigger
          aria-label="展开建议列表"
          className="shrink-0 size-5 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-ink transition-colors cursor-pointer"
        >
          <ChevronDown size={14} strokeWidth={1.75} />
        </BaseUiCombobox.Trigger>
      </BaseUiCombobox.InputGroup>

      <BaseUiCombobox.Portal>
        <BaseUiCombobox.Positioner sideOffset={6} align="start" className="z-50">
          <BaseUiCombobox.Popup
            className={cn(
              "min-w-[var(--anchor-width)] max-h-[260px] overflow-y-auto rounded-control bg-surface border border-hairline p-1 text-ink outline-none",
              popupClassName,
            )}
            style={{ boxShadow: "var(--shadow-popover)" }}
          >
            <BaseUiCombobox.Empty className="px-3 py-2 text-caption text-ink-muted empty:hidden">
              {emptyMessage}
            </BaseUiCombobox.Empty>
            <BaseUiCombobox.List>
              {(item: BaseComboboxOption) => (
                <BaseUiCombobox.Item
                  key={item.value}
                  value={item}
                  className="flex items-center justify-between gap-2 rounded-sm px-3 py-2 text-caption cursor-pointer outline-none select-none data-[highlighted]:bg-surface-hover"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium text-ink">{item.label ?? item.value}</div>
                    {item.description || (item.label && item.label !== item.value) ? (
                      <div className="text-micro text-ink-muted truncate">
                        {item.description ?? item.value}
                      </div>
                    ) : null}
                  </div>
                  <BaseUiCombobox.ItemIndicator className="shrink-0 text-accent">
                    <Check size={14} strokeWidth={2} />
                  </BaseUiCombobox.ItemIndicator>
                </BaseUiCombobox.Item>
              )}
            </BaseUiCombobox.List>
          </BaseUiCombobox.Popup>
        </BaseUiCombobox.Positioner>
      </BaseUiCombobox.Portal>
    </BaseUiCombobox.Root>
  );
}
