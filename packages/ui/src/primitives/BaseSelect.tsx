import type { ReactNode } from "react";
import { Select as BaseUiSelect } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "../lib/cn.ts";

export interface BaseSelectOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
}

export interface BaseSelectProps {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly options: readonly BaseSelectOption[];
  readonly placeholder?: string;
  readonly ariaLabel?: string;
  readonly disabled?: boolean;
  readonly triggerClassName?: string;
  readonly leading?: ReactNode;
}

export function BaseSelect({
  value,
  onValueChange,
  options,
  placeholder = "请选择",
  ariaLabel,
  disabled = false,
  triggerClassName,
  leading,
}: BaseSelectProps) {
  const selected = options.find((o) => o.value === value);

  return (
    <BaseUiSelect.Root
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange(next);
      }}
    >
      <BaseUiSelect.Trigger
        aria-label={ariaLabel}
        className={cn(
          "h-10 w-full px-3 rounded-sm bg-recessed hover:bg-surface-hover text-caption text-ink inline-flex items-center justify-between gap-2 transition-colors outline-none cursor-pointer",
          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
          disabled && "opacity-50 cursor-not-allowed",
          triggerClassName,
        )}
      >
        <span className="flex items-center gap-2 min-w-0 truncate">
          {leading}
          <BaseUiSelect.Value className="truncate">
            {selected ? selected.label : placeholder}
          </BaseUiSelect.Value>
        </span>
        <BaseUiSelect.Icon className="shrink-0 text-ink-muted">
          <ChevronDown size={14} strokeWidth={1.75} />
        </BaseUiSelect.Icon>
      </BaseUiSelect.Trigger>
      <BaseUiSelect.Portal>
        <BaseUiSelect.Positioner sideOffset={8} alignItemWithTrigger={false} className="z-50">
          <BaseUiSelect.Popup
            className="min-w-[200px] max-h-[280px] overflow-y-auto rounded-control bg-surface p-1 text-ink outline-none"
            style={{ boxShadow: "var(--shadow-popover)" }}
          >
            {options.map((opt) => (
              <BaseUiSelect.Item
                key={opt.value}
                value={opt.value}
                className="flex items-center justify-between gap-2 rounded-sm px-3 py-2 text-caption cursor-pointer outline-none select-none data-[highlighted]:bg-surface-hover"
              >
                <div className="min-w-0">
                  <BaseUiSelect.ItemText className="block truncate font-medium text-ink">
                    {opt.label}
                  </BaseUiSelect.ItemText>
                  {opt.description ? (
                    <span className="block text-micro text-ink-muted truncate">{opt.description}</span>
                  ) : null}
                </div>
                <BaseUiSelect.ItemIndicator className="shrink-0 text-accent">
                  <Check size={14} strokeWidth={2} />
                </BaseUiSelect.ItemIndicator>
              </BaseUiSelect.Item>
            ))}
          </BaseUiSelect.Popup>
        </BaseUiSelect.Positioner>
      </BaseUiSelect.Portal>
    </BaseUiSelect.Root>
  );
}
