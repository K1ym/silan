import { useMemo } from "react";
import { Badge, Button, Calendar } from "@silan/ui/components";
import type { DailyCalendarDaySummary, DailyDateKey, DailyMonthKey } from "../../transport/w3a-types.ts";
import {
  formatDateHeading,
  parseDateKeyLocal,
  toLocalDateKey,
  toMonthKey,
  type TodayCalendarGranularity,
} from "./today-helpers.ts";

export interface TodayCalendarBarProps {
  todayKey: DailyDateKey;
  selectedDate: DailyDateKey;
  visibleMonth: DailyMonthKey;
  granularity?: TodayCalendarGranularity;
  daySummaries: Readonly<Record<string, DailyCalendarDaySummary>>;
  onGranularityChange?: (granularity: TodayCalendarGranularity) => void;
  onSelectDate: (dateKey: DailyDateKey) => void;
  onChangeMonth: (monthKey: DailyMonthKey) => void;
}

function parseMonthStart(monthKey: DailyMonthKey): Date {
  const y = Number(monthKey.slice(0, 4));
  const m = Number(monthKey.slice(5, 7));
  return new Date(y, m - 1, 1);
}

export function TodayCalendarBar({
  todayKey,
  selectedDate,
  visibleMonth,
  daySummaries,
  onSelectDate,
  onChangeMonth,
}: TodayCalendarBarProps) {
  const selectedDateObj = useMemo(() => parseDateKeyLocal(selectedDate), [selectedDate]);
  const monthObj = useMemo(() => parseMonthStart(visibleMonth), [visibleMonth]);

  const activeDates = useMemo(() => {
    const out: Date[] = [];
    for (const [dateKey, info] of Object.entries(daySummaries)) {
      if (info.hasNote || info.memoryCount > 0 || info.wikiUpdateCount > 0 || info.followupCount > 0) {
        out.push(parseDateKeyLocal(dateKey));
      }
    }
    return out;
  }, [daySummaries]);

  const activeDaysInMonth = useMemo(
    () =>
      Object.values(daySummaries).filter(
        (d) =>
          d.date.startsWith(visibleMonth) &&
          (d.hasNote || d.memoryCount > 0 || d.wikiUpdateCount > 0 || d.followupCount > 0),
      ).length,
    [daySummaries, visibleMonth],
  );

  const selectedSummary = daySummaries[selectedDate];

  return (
    <aside
      aria-label="日历与日迹回溯"
      data-today-calendar=""
      className="flex w-full flex-col gap-3 rounded-2xl border border-border-hairline bg-card p-4 shadow-xs lg:w-[296px] lg:shrink-0"
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <span className="text-xs font-medium text-muted-foreground tabular-nums">
          本月有记录 {activeDaysInMonth} 天
        </span>
        {selectedDate !== todayKey ? (
          <Button size="sm" variant="ghost" onClick={() => onSelectDate(todayKey)}>
            回到今天
          </Button>
        ) : (
          <Badge variant="soft" tone="neutral">
            今天
          </Badge>
        )}
      </div>

      <Calendar
        mode="single"
        selected={selectedDateObj}
        month={monthObj}
        onMonthChange={(nextMonth) => onChangeMonth(toMonthKey(toLocalDateKey(nextMonth)))}
        onSelect={(date) => {
          if (date) onSelectDate(toLocalDateKey(date));
        }}
        modifiers={{ hasActivity: activeDates }}
        modifiersClassNames={{
          hasActivity:
            "relative after:pointer-events-none after:absolute after:bottom-1 after:start-1/2 after:size-1 after:-translate-x-1/2 after:rounded-full after:bg-foreground/45",
        }}
        className="w-full p-0"
      />

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-hairline pt-2.5 text-xs text-muted-foreground">
        <span className="truncate font-medium text-foreground/85 tabular-nums">
          {formatDateHeading(selectedDate)}
        </span>
        <span className="tabular-nums">
          {selectedSummary
            ? `${selectedSummary.blockCount} 随笔 · ${selectedSummary.followupCount} 跟进`
            : "暂无日迹"}
        </span>
      </div>
    </aside>
  );
}
