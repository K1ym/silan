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

const WEEKDAY_SHORT = ["日", "一", "二", "三", "四", "五", "六"] as const;

function shiftDateKey(dateKey: DailyDateKey, deltaDays: number): DailyDateKey {
  const d = parseDateKeyLocal(dateKey);
  d.setDate(d.getDate() + deltaDays);
  return toLocalDateKey(d);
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

  const weekStrip = useMemo(() => {
    return Array.from({ length: 7 }, (_, i) => {
      const dateKey = shiftDateKey(selectedDate, i - 3);
      const d = parseDateKeyLocal(dateKey);
      const info = daySummaries[dateKey];
      const hasActivity = Boolean(
        info && (info.hasNote || info.memoryCount > 0 || info.wikiUpdateCount > 0 || info.followupCount > 0),
      );
      return {
        dateKey,
        dayNum: d.getDate(),
        weekday: WEEKDAY_SHORT[d.getDay()] ?? "",
        isToday: dateKey === todayKey,
        isSelected: dateKey === selectedDate,
        hasActivity,
      };
    });
  }, [daySummaries, selectedDate, todayKey]);

  return (
    <aside
      aria-label="日历"
      data-today-calendar=""
      className="w-full min-w-0 lg:w-[292px] lg:shrink-0"
    >
      {/* Compact horizontal 7-day strip on mobile & tablet (< lg) */}
      <div className="flex flex-col gap-2 rounded-2xl border border-border-hairline bg-card p-3 shadow-xs lg:hidden">
        <div className="flex items-center justify-between gap-2 px-1">
          <span className="text-xs font-medium text-muted-foreground tabular-nums">
            {formatDateHeading(selectedDate)}
          </span>
          {selectedDate !== todayKey ? (
            <Button size="sm" variant="ghost" onClick={() => onSelectDate(todayKey)}>
              回到今天
            </Button>
          ) : null}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {weekStrip.map((day) => (
            <button
              key={day.dateKey}
              type="button"
              onClick={() => onSelectDate(day.dateKey)}
              aria-pressed={day.isSelected}
              className={`flex cursor-pointer flex-col items-center gap-0.5 rounded-xl py-1.5 text-xs transition-colors ${
                day.isSelected
                  ? "bg-primary text-primary-foreground"
                  : day.isToday
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
              }`}
            >
              <span className="text-[10px] opacity-80">{day.weekday}</span>
              <span className="font-medium tabular-nums">{day.dayNum}</span>
              <span
                aria-hidden="true"
                className={`size-1 rounded-full ${
                  day.hasActivity
                    ? day.isSelected
                      ? "bg-primary-foreground/85"
                      : "bg-foreground/45"
                    : "bg-transparent"
                }`}
              />
            </button>
          ))}
        </div>
      </div>

      {/* Desktop compact Chinese Calendar (>= lg) */}
      <div className="hidden flex-col gap-3 rounded-2xl border border-border-hairline bg-card p-4 shadow-xs lg:flex">
        <div className="flex items-center justify-between gap-2 px-1">
          <span className="text-xs font-medium text-muted-foreground tabular-nums">
            {visibleMonth.replace("-", " 年 ")} 月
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
      </div>
    </aside>
  );
}
