import { useMemo } from "react";
import { Select } from "@base-ui/react/select";
import { CaretDown, Check } from "../icons";
import { cn } from "../lib/cn";

export interface SelectFieldOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectFieldProps {
  value: string;
  onValueChange?: (value: string) => void;
  onChange?: (value: string) => void;
  options: readonly SelectFieldOption[];
  placeholder?: string;
  ariaLabel?: string;
  id?: string;
  disabled?: boolean;
  className?: string;
  size?: "sm" | "md";
  tone?: "surface" | "field" | "canvas" | "page";
}

const EMPTY_SENTINEL = "__silan_select_empty__";

/**
 * Unified Silan Select primitive wrapping `@base-ui/react/select`:
 * - Styled with Porcelain surface tokens (`rounded-control`, `border-line`, `mat-glass-chrome`).
 * - Handles empty-string (`""`) option values cleanly without falling back to placeholder text.
 * - Safe for SSR (`renderToStaticMarkup`).
 */
export function SelectField({
  value,
  onValueChange,
  onChange,
  options,
  placeholder = "请选择…",
  ariaLabel,
  id,
  disabled = false,
  className,
  size = "md",
  tone = "surface",
}: SelectFieldProps) {
  const hasEmptyOption = useMemo(() => options.some((o) => o.value === ""), [options]);
  const mappedOptions = useMemo(
    () => options.map((o) => ({ ...o, _raw: o.value === "" ? EMPTY_SENTINEL : o.value })),
    [options],
  );
  const items = useMemo(
    () => mappedOptions.map((o) => ({ value: o._raw, label: o.label })),
    [mappedOptions],
  );

  const selectedRaw = value === ""
    ? (hasEmptyOption ? EMPTY_SENTINEL : null)
    : (mappedOptions.some((o) => o._raw === value) ? value : null);
  const selectedLabel = mappedOptions.find((o) => o._raw === selectedRaw)?.label;

  const handleChange = (next: string | null) => {
    if (next === null) return;
    const decoded = next === EMPTY_SENTINEL ? "" : next;
    onValueChange?.(decoded);
    onChange?.(decoded);
  };

  return (
    <Select.Root value={selectedRaw} items={items} disabled={disabled} onValueChange={handleChange}>
      <Select.Trigger
        id={id}
        aria-label={ariaLabel}
        data-silan-control="select-trigger"
        className={cn(
          "inline-flex items-center justify-between gap-1.5 rounded-control border border-line text-left text-ink outline-none transition-colors focus-visible:border-line-strong focus-visible:ring-2 focus-visible:ring-ring-accent disabled:pointer-events-none disabled:opacity-50",
          tone === "surface" && "bg-surface",
          tone === "field" && "bg-field",
          tone === "canvas" && "bg-canvas",
          tone === "page" && "bg-page",
          size === "sm"
            ? "h-7.5 px-2 text-meta max-sm:min-h-10"
            : "h-8 px-2.5 text-ui max-sm:min-h-10",
          className,
        )}
      >
        <Select.Value placeholder={placeholder} className="min-w-0 flex-1 truncate">
          {selectedLabel ?? placeholder}
        </Select.Value>
        <Select.Icon className="shrink-0 text-ink-3">
          <CaretDown size={11.5} />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner sideOffset={4} alignItemWithTrigger={false} className="z-50">
          <Select.Popup className="mat-glass-chrome max-h-64 min-w-[var(--anchor-width)] overflow-y-auto rounded-popover p-1 outline-none">
            <Select.List className="flex flex-col gap-0.5">
              {mappedOptions.map((opt) => (
                <Select.Item
                  key={opt._raw}
                  value={opt._raw}
                  disabled={opt.disabled}
                  className="flex min-h-7.5 cursor-default select-none items-center justify-between gap-2 rounded-row px-2.5 py-1 text-ui text-ink outline-none transition-colors data-[highlighted]:bg-hover data-[selected]:bg-accent-tint data-[selected]:font-medium data-[selected]:text-accent-ink data-[disabled]:opacity-45"
                >
                  <Select.ItemText className="min-w-0 flex-1 truncate">{opt.label}</Select.ItemText>
                  <Select.ItemIndicator className="shrink-0 text-accent-ink">
                    <Check size={12.5} weight="bold" />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
