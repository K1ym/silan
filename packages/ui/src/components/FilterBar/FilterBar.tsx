import { Check, Filter, Plus, RotateCcw, X } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { cn } from "../../lib/utils.ts";
import { Popover } from "../Popover/Popover.tsx";

export interface FilterOption {
  readonly value: string;
  readonly label: string;
}

export interface FilterField {
  readonly key: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly options: readonly FilterOption[];
}

export interface ActiveFilter {
  readonly key: string;
  readonly value: string;
}

export interface FilterBarProps {
  fields: readonly FilterField[];
  value?: readonly ActiveFilter[];
  defaultValue?: readonly ActiveFilter[];
  onValueChange?: (filters: ActiveFilter[]) => void;
  addLabel?: string;
  resetLabel?: string;
  trailing?: ReactNode;
  className?: string;
}

export function FilterBar({
  fields,
  value: controlled,
  defaultValue = [],
  onValueChange,
  addLabel = "筛选",
  resetLabel = "重置",
  trailing,
  className,
}: FilterBarProps) {
  const [uncontrolled, setUncontrolled] = useState<ActiveFilter[]>([...defaultValue]);
  const [open, setOpen] = useState(false);
  const [activeFieldKey, setActiveFieldKey] = useState<string>(fields[0]?.key ?? "");
  const filters = controlled !== undefined ? controlled : uncontrolled;

  const fieldMap = useMemo(() => new Map(fields.map((f) => [f.key, f])), [fields]);
  const selectedField = fieldMap.get(activeFieldKey) ?? fields[0];

  const update = (next: ActiveFilter[]) => {
    if (controlled === undefined) setUncontrolled(next);
    onValueChange?.(next);
  };

  const toggleOption = (key: string, val: string) => {
    const exists = filters.some((f) => f.key === key && f.value === val);
    if (exists) {
      update(filters.filter((f) => !(f.key === key && f.value === val)));
    } else {
      update([...filters, { key, value: val }]);
    }
  };

  const removeFilter = (key: string, val: string) => {
    update(filters.filter((f) => !(f.key === key && f.value === val)));
  };

  return (
    <div
      data-slot="filter-bar"
      className={cn("flex flex-wrap items-center justify-between gap-2", className)}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Trigger
            render={
              <button
                type="button"
                aria-label={addLabel}
                data-slot="filter-bar-add"
                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[6px] border border-dashed border-border-strong bg-transparent px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-foreground/35 hover:bg-accent/55 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Plus className="size-3.5" aria-hidden="true" />
                <span>{addLabel}</span>
              </button>
            }
          />
          <Popover.Portal>
            <Popover.Content size="sm" align="start" className="w-64 p-0">
              <div className="flex items-center gap-1.5 border-b border-border/70 bg-card-footer px-3 py-2 text-[11px] font-medium text-muted-foreground">
                <Filter className="size-3" aria-hidden="true" />
                <span>按维度筛选</span>
              </div>
              {fields.length > 1 ? (
                <div className="flex flex-wrap gap-1 border-b border-border/60 px-2.5 py-2">
                  {fields.map((field) => {
                    const isCurrent = selectedField?.key === field.key;
                    return (
                      <button
                        key={field.key}
                        type="button"
                        onClick={() => setActiveFieldKey(field.key)}
                        className={cn(
                          "inline-flex h-6 cursor-pointer items-center gap-1 rounded-[5px] px-2 text-xs transition-colors",
                          isCurrent
                            ? "bg-fill-active font-medium text-foreground"
                            : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                        )}
                      >
                        {field.icon ? <span className="inline-flex shrink-0">{field.icon}</span> : null}
                        <span>{field.label}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
              <div className="flex flex-col gap-0.5 p-1.5">
                {selectedField?.options.map((option) => {
                  const checked = filters.some(
                    (f) => f.key === selectedField.key && f.value === option.value,
                  );
                  return (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => toggleOption(selectedField.key, option.value)}
                      className={cn(
                        "flex h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-[6px] px-2 text-left text-xs transition-colors",
                        checked
                          ? "bg-fill-active font-medium text-foreground"
                          : "text-foreground/90 hover:bg-accent/55",
                      )}
                    >
                      <span className="truncate">{option.label}</span>
                      {checked ? <Check className="size-3.5 shrink-0 text-foreground" aria-hidden="true" /> : null}
                    </button>
                  );
                })}
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>

        {filters.map((item) => {
          const field = fieldMap.get(item.key);
          const opt = field?.options.find((o) => o.value === item.value);
          const fieldLabel = field?.label ?? item.key;
          const optLabel = opt?.label ?? item.value;
          return (
            <span
              key={`${item.key}:${item.value}`}
              data-slot="filter-bar-chip"
              className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-border/85 bg-card pl-2 pr-1 text-xs text-foreground shadow-xs"
            >
              <span className="text-muted-foreground">{fieldLabel}</span>
              <span className="text-muted-foreground/60" aria-hidden="true">·</span>
              <span className="font-medium">{optLabel}</span>
              <button
                type="button"
                aria-label={`移除筛选 ${fieldLabel} ${optLabel}`}
                onClick={() => removeFilter(item.key, item.value)}
                className="inline-flex size-4 cursor-pointer items-center justify-center rounded-[4px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </span>
          );
        })}

        {filters.length > 0 ? (
          <button
            type="button"
            onClick={() => update([])}
            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-xs text-muted-foreground transition-colors hover:bg-accent/55 hover:text-foreground"
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            <span>{resetLabel}</span>
          </button>
        ) : null}
      </div>

      {trailing ? <div className="flex shrink-0 items-center gap-2">{trailing}</div> : null}
    </div>
  );
}
