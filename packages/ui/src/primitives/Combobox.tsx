import { useCallback, useMemo } from "react";
import { Combobox as BaseCombobox } from "@base-ui/react/combobox";
import { CaretUpDown, Check, X } from "../icons";
import { cn } from "../lib/cn";
import { Badge } from "./Badge";

export interface ComboboxOption {
  value: string;
  label: string;
  description?: string;
  badge?: string;
  disabled?: boolean;
}

interface ComboboxBaseProps {
  options: readonly ComboboxOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  ariaLabel?: string;
  id?: string;
  name?: string;
  disabled?: boolean;
  clearable?: boolean;
  size?: "sm" | "md";
  tone?: "field" | "surface";
  className?: string;
}

export interface ComboboxSingleProps extends ComboboxBaseProps {
  multiple?: false;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
}

export interface ComboboxMultipleProps extends ComboboxBaseProps {
  multiple: true;
  value?: readonly string[];
  defaultValue?: readonly string[];
  onValueChange?: (value: string[]) => void;
}

export type ComboboxProps = ComboboxSingleProps | ComboboxMultipleProps;

function ComboboxPopupContent({ emptyText }: { emptyText: string }) {
  return (
    <BaseCombobox.Portal>
      <BaseCombobox.Positioner sideOffset={4} className="z-50">
        <BaseCombobox.Popup className="mat-glass-chrome max-h-64 min-w-[var(--anchor-width)] overflow-y-auto rounded-popover p-1 outline-none">
          <BaseCombobox.Empty className="px-2.5 py-4 text-center text-meta text-ink-3 empty:hidden">
            {emptyText}
          </BaseCombobox.Empty>
          <BaseCombobox.List className="flex flex-col gap-0.5 empty:hidden">
            {(item: ComboboxOption) => (
              <BaseCombobox.Item
                key={item.value}
                value={item.value}
                disabled={item.disabled}
                className="flex min-h-8 cursor-default select-none items-center justify-between gap-2 rounded-row px-2.5 py-1.5 text-ui text-ink outline-none transition-colors duration-fast data-[highlighted]:bg-hover data-[selected]:bg-accent-tint data-[selected]:text-accent-ink data-[disabled]:pointer-events-none data-[disabled]:opacity-45"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate font-medium">{item.label}</span>
                    {item.badge && (
                      <Badge tone="neutral" className="shrink-0">
                        {item.badge}
                      </Badge>
                    )}
                  </span>
                  {item.description && (
                    <span className="truncate text-meta text-ink-3">
                      {item.description}
                    </span>
                  )}
                </span>
                <BaseCombobox.ItemIndicator className="shrink-0 text-accent-ink">
                  <Check size={12.5} weight="bold" aria-hidden="true" />
                </BaseCombobox.ItemIndicator>
              </BaseCombobox.Item>
            )}
          </BaseCombobox.List>
        </BaseCombobox.Popup>
      </BaseCombobox.Positioner>
    </BaseCombobox.Portal>
  );
}

/**
 * Headless Silan Combobox primitive wrapping `@base-ui/react/combobox`.
 * Supports both single-select and multi-select with removable porcelain Chips,
 * live search filtering across label/description/badge, keyboard navigation,
 * and Liquid Glass `.mat-glass-chrome` popup chrome.
 */
export function Combobox(props: ComboboxProps) {
  const {
    options,
    placeholder = "请选择…",
    searchPlaceholder,
    emptyText = "未找到匹配项",
    ariaLabel,
    id,
    name,
    disabled = false,
    clearable = false,
    size = "md",
    tone = "field",
    className,
  } = props;

  const collection = useMemo(
    () =>
      BaseCombobox.createItems(options, {
        getValue: (opt) => opt.value,
        getLabel: (opt) => opt.label,
      }),
    [options],
  );

  const optionByValue = useMemo(() => {
    const map = new Map<string, ComboboxOption>();
    for (const opt of options) {
      map.set(opt.value, opt);
    }
    return map;
  }, [options]);

  const filterOption = useCallback((item: ComboboxOption, query: string) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      item.label.toLowerCase().includes(q) ||
      item.value.toLowerCase().includes(q) ||
      (item.description?.toLowerCase().includes(q) ?? false) ||
      (item.badge?.toLowerCase().includes(q) ?? false)
    );
  }, []);

  const frameClass = cn(
    "flex w-full items-center gap-1.5 rounded-control border border-line transition-colors duration-fast",
    "focus-within:border-line-strong focus-within:ring-2 focus-within:ring-ring-accent",
    tone === "field" ? "bg-field" : "bg-surface",
    disabled && "pointer-events-none opacity-50",
    className,
  );

  const actionButtonClass =
    "inline-flex size-5 shrink-0 items-center justify-center rounded-badge text-ink-3 transition-colors duration-fast hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-accent";

  if (props.multiple) {
    return (
      <BaseCombobox.Root<string, true, ComboboxOption>
        multiple
        items={collection}
        filter={filterOption}
        value={props.value}
        defaultValue={props.defaultValue}
        onValueChange={
          props.onValueChange ? (next) => props.onValueChange?.(next) : undefined
        }
        disabled={disabled}
        id={id}
        name={name}
      >
        <BaseCombobox.InputGroup
          data-silan-control="combobox"
          data-multiple="true"
          className={cn(
            frameClass,
            size === "sm"
              ? "min-h-8 px-2 py-1 max-sm:min-h-10"
              : "min-h-8.5 px-2.5 py-1 max-sm:min-h-10",
          )}
        >
          <BaseCombobox.Chips className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            <BaseCombobox.Value>
              {(selectedRaw: readonly string[] | null) => {
                const selectedValues = Array.isArray(selectedRaw) ? selectedRaw : [];
                return (
                  <>
                    {selectedValues.map((val) => {
                      const chipLabel = optionByValue.get(val)?.label ?? val;
                      return (
                        <BaseCombobox.Chip
                          key={val}
                          className="inline-flex max-w-full items-center gap-1 rounded-badge border border-line bg-surface px-1.5 py-0.5 text-meta leading-none text-ink shadow-hairline outline-none focus-visible:border-line-accent focus-visible:ring-2 focus-visible:ring-ring-accent"
                        >
                          <span className="truncate">{chipLabel}</span>
                          <BaseCombobox.ChipRemove
                            aria-label={`移除 ${chipLabel}`}
                            className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors duration-fast hover:bg-hover hover:text-ink"
                          >
                            <X size={10} />
                          </BaseCombobox.ChipRemove>
                        </BaseCombobox.Chip>
                      );
                    })}
                    <BaseCombobox.Input
                      placeholder={
                        selectedValues.length === 0
                          ? placeholder
                          : (searchPlaceholder ?? "")
                      }
                      aria-label={ariaLabel}
                      className={cn(
                        "min-w-16 flex-1 bg-transparent text-ink placeholder:text-ink-3 outline-none disabled:cursor-not-allowed",
                        size === "sm" ? "text-meta" : "text-ui",
                      )}
                    />
                  </>
                );
              }}
            </BaseCombobox.Value>
          </BaseCombobox.Chips>

          {clearable && (
            <BaseCombobox.Clear aria-label="清空全部选择" className={actionButtonClass}>
              <X size={11.5} />
            </BaseCombobox.Clear>
          )}
          <BaseCombobox.Trigger aria-label="展开选项" className={actionButtonClass}>
            <CaretUpDown size={12.5} />
          </BaseCombobox.Trigger>
        </BaseCombobox.InputGroup>

        <ComboboxPopupContent emptyText={emptyText} />
      </BaseCombobox.Root>
    );
  }

  const singleValue =
    props.value !== undefined ? (props.value === "" ? null : props.value) : undefined;
  const singleDefault =
    props.defaultValue !== undefined
      ? props.defaultValue === ""
        ? null
        : props.defaultValue
      : undefined;

  return (
    <BaseCombobox.Root<string, false, ComboboxOption>
      items={collection}
      filter={filterOption}
      value={singleValue}
      defaultValue={singleDefault}
      onValueChange={
        props.onValueChange
          ? (next) => props.onValueChange?.(next ?? "")
          : undefined
      }
      disabled={disabled}
      id={id}
      name={name}
    >
      <BaseCombobox.InputGroup
        data-silan-control="combobox"
        className={cn(
          frameClass,
          size === "sm"
            ? "h-7.5 px-2.5 max-sm:min-h-10"
            : "h-8.5 px-3 max-sm:min-h-10",
        )}
      >
        <BaseCombobox.Input
          placeholder={placeholder}
          aria-label={ariaLabel}
          className={cn(
            "min-w-0 flex-1 bg-transparent text-ink placeholder:text-ink-3 outline-none disabled:cursor-not-allowed",
            size === "sm" ? "text-meta" : "text-ui",
          )}
        />
        {clearable && (
          <BaseCombobox.Clear aria-label="清空选择" className={actionButtonClass}>
            <X size={11.5} />
          </BaseCombobox.Clear>
        )}
        <BaseCombobox.Trigger aria-label="展开选项" className={actionButtonClass}>
          <CaretUpDown size={12.5} />
        </BaseCombobox.Trigger>
      </BaseCombobox.InputGroup>

      <ComboboxPopupContent emptyText={emptyText} />
    </BaseCombobox.Root>
  );
}
