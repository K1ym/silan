import { endOfMonth, startOfMonth, subDays } from "date-fns";
import { Calendar as CalendarIcon, ChevronDown } from "lucide-react";
import { useState } from "react";
import { cn } from "../../lib/utils.ts";
import { Button } from "../Button/Button.tsx";
import { Popover } from "../Popover/Popover.tsx";
import { Calendar, formatCalendarDate } from "../coss/calendar.tsx";

export interface DateRangeValue {
  readonly from?: Date;
  readonly to?: Date;
}

export interface DatePickerProps {
  value?: Date;
  defaultValue?: Date;
  onValueChange?: (date: Date | undefined) => void;
  placeholder?: string;
  referenceDate?: Date;
  showPresets?: boolean;
  disabled?: boolean;
  "aria-label"?: string;
  className?: string;
}

export interface DateRangePickerProps {
  value?: DateRangeValue;
  defaultValue?: DateRangeValue;
  onValueChange?: (range: DateRangeValue | undefined) => void;
  placeholder?: string;
  referenceDate?: Date;
  showPresets?: boolean;
  disabled?: boolean;
  "aria-label"?: string;
  className?: string;
}

export function DatePicker({
  value: controlled,
  defaultValue,
  onValueChange,
  placeholder = "选择日期",
  referenceDate,
  showPresets = true,
  disabled = false,
  "aria-label": ariaLabel = "选择日期",
  className,
}: DatePickerProps) {
  const [uncontrolled, setUncontrolled] = useState<Date | undefined>(defaultValue);
  const [open, setOpen] = useState(false);
  const current = controlled !== undefined ? controlled : uncontrolled;
  const anchorToday = referenceDate ?? new Date(2026, 11, 26);

  const selectDate = (next: Date | undefined) => {
    if (controlled === undefined) setUncontrolled(next);
    onValueChange?.(next);
    if (next) setOpen(false);
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        render={
          <button
            type="button"
            disabled={disabled}
            aria-label={ariaLabel}
            data-slot="date-picker-trigger"
            className={cn(
              "inline-flex h-8 min-w-44 cursor-pointer items-center justify-between gap-2 rounded-md border border-input bg-background px-2.5 text-sm text-foreground shadow-keycap-secondary transition-[border-color,background-color] hover:border-border-strong hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-55",
              className,
            )}
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <CalendarIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className={cn("truncate tabular-nums", !current && "text-muted-foreground")}>
                {current ? formatCalendarDate(current) : placeholder}
              </span>
            </span>
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          </button>
        }
      />
      <Popover.Portal>
        <Popover.Content size="md" className="w-auto p-0">
          <div className="flex flex-col">
            {showPresets ? (
              <div className="flex items-center gap-1 border-b border-border/70 bg-card-footer px-3 py-2">
                <Button size="sm" variant="ghost" onClick={() => selectDate(anchorToday)}>
                  今天
                </Button>
                <Button size="sm" variant="ghost" onClick={() => selectDate(subDays(anchorToday, 1))}>
                  昨天
                </Button>
                <Button size="sm" variant="ghost" onClick={() => selectDate(subDays(anchorToday, 6))}>
                  7 天前
                </Button>
              </div>
            ) : null}
            <div className="p-2">
              <Calendar
                mode="single"
                defaultMonth={current ?? anchorToday}
                selected={current}
                onSelect={selectDate}
              />
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function DateRangePicker({
  value: controlled,
  defaultValue,
  onValueChange,
  placeholder = "选择日期区间",
  referenceDate,
  showPresets = true,
  disabled = false,
  "aria-label": ariaLabel = "选择日期区间",
  className,
}: DateRangePickerProps) {
  const [uncontrolled, setUncontrolled] = useState<DateRangeValue | undefined>(defaultValue);
  const [open, setOpen] = useState(false);
  const current = controlled !== undefined ? controlled : uncontrolled;
  const anchorToday = referenceDate ?? new Date(2026, 11, 26);

  const selectRange = (next: DateRangeValue | undefined) => {
    if (controlled === undefined) setUncontrolled(next);
    onValueChange?.(next);
  };

  const formattedLabel = current?.from
    ? current.to
      ? `${formatCalendarDate(current.from)} – ${formatCalendarDate(current.to)}`
      : formatCalendarDate(current.from)
    : placeholder;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        render={
          <button
            type="button"
            disabled={disabled}
            aria-label={ariaLabel}
            data-slot="date-range-picker-trigger"
            className={cn(
              "inline-flex h-8 min-w-56 cursor-pointer items-center justify-between gap-2 rounded-md border border-input bg-background px-2.5 text-sm text-foreground shadow-keycap-secondary transition-[border-color,background-color] hover:border-border-strong hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-55",
              className,
            )}
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <CalendarIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className={cn("truncate tabular-nums", !current?.from && "text-muted-foreground")}>
                {formattedLabel}
              </span>
            </span>
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          </button>
        }
      />
      <Popover.Portal>
        <Popover.Content size="md" className="w-auto p-0">
          <div className="flex flex-col">
            {showPresets ? (
              <div className="flex flex-wrap items-center gap-1 border-b border-border/70 bg-card-footer px-3 py-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    selectRange({ from: anchorToday, to: anchorToday });
                    setOpen(false);
                  }}
                >
                  今天
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    selectRange({ from: subDays(anchorToday, 6), to: anchorToday });
                    setOpen(false);
                  }}
                >
                  近 7 天
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    selectRange({ from: startOfMonth(anchorToday), to: endOfMonth(anchorToday) });
                    setOpen(false);
                  }}
                >
                  本月
                </Button>
              </div>
            ) : null}
            <div className="p-2">
              <Calendar
                mode="range"
                defaultMonth={current?.from ?? anchorToday}
                selected={current?.from ? { from: current.from, to: current.to } : undefined}
                onSelect={(r) => selectRange(r ? { from: r.from, to: r.to } : undefined)}
              />
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
