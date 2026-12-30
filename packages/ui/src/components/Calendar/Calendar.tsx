import { DayPicker } from "react-day-picker";
import { zhCN } from "date-fns/locale";
import { cn } from "../../lib/cn.ts";

export interface CalendarProps {
  readonly selected?: Date;
  readonly onSelect?: (date: Date | undefined) => void;
  readonly month?: Date;
  readonly onMonthChange?: (month: Date) => void;
  readonly className?: string;
}

export function Calendar({
  selected,
  onSelect,
  month,
  onMonthChange,
  className,
}: CalendarProps) {
  return (
    <div className={cn("silan-calendar select-none", className)}>
      <DayPicker
        mode="single"
        locale={zhCN}
        selected={selected}
        onSelect={onSelect}
        month={month}
        onMonthChange={onMonthChange}
        showOutsideDays
      />
    </div>
  );
}
