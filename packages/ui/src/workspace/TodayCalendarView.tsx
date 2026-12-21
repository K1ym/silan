import { useMemo } from "react";
import { DayPicker, type DayButtonProps } from "@daypicker/react";
import { addDays, addMonths, addWeeks, format, isSameDay, startOfWeek, subMonths, subWeeks } from "date-fns";
import { zhCN } from "date-fns/locale/zh-CN";
import { CaretLeft, CaretRight, NotePencil } from "../icons";
import { cn } from "../lib/cn";

export type TodayCalendarMode = "month" | "week" | "day";

export type TodayCalendarEvent = {
  id: string;
  timeLabel: string;
  title: string;
  accountLabel: string;
};

const WEEKDAY_SHORT = ["一", "二", "三", "四", "五", "六", "日"] as const;
const MODE_TABS: readonly { mode: TodayCalendarMode; label: string }[] = [
  { mode: "month", label: "月" },
  { mode: "week", label: "周" },
  { mode: "day", label: "日" },
];

const EMPTY_DATE_SET: ReadonlySet<string> = new Set();

export function formatCalendarDateKey(date: Date): string {
  return format(date, "yyyy-MM-dd");
}

export function shiftCalendarDate(date: Date, mode: TodayCalendarMode, delta: -1 | 1): Date {
  if (mode === "month") return delta > 0 ? addMonths(date, 1) : subMonths(date, 1);
  if (mode === "week") return delta > 0 ? addWeeks(date, 1) : subWeeks(date, 1);
  return addDays(date, delta);
}

type DotTone = "followup" | "schedule" | "note" | null;

function resolveDotTone(
  dateKey: string,
  followupDates: ReadonlySet<string>,
  scheduleDates: ReadonlySet<string>,
  noteDates: ReadonlySet<string>,
): DotTone {
  if (followupDates.has(dateKey)) return "followup";
  if (scheduleDates.has(dateKey)) return "schedule";
  return noteDates.has(dateKey) ? "note" : null;
}

const DOT_CLASS: Record<Exclude<DotTone, null>, string> = {
  followup: "today-dot today-dot--followup",
  schedule: "today-dot today-dot--schedule",
  note: "today-dot today-dot--note",
};

function EmptyMonthCaption() {
  return <></>;
}

export interface TodayCalendarViewProps {
  selectedDate: Date;
  todayDate: Date;
  mode: TodayCalendarMode;
  noteDates?: ReadonlySet<string>;
  followupDates?: ReadonlySet<string>;
  scheduleDates?: ReadonlySet<string>;
  caldavConnectedCount?: number;
  selectedDayEvents?: readonly TodayCalendarEvent[];
  onSelectDate: (date: Date) => void;
  onChangeMode: (mode: TodayCalendarMode) => void;
  onLogEventToNote?: (event: TodayCalendarEvent) => void;
  compact?: boolean;
  idPrefix?: string;
  className?: string;
}

/**
 * Pure Props-only Day/Week/Month calendar & schedule surface built on `@daypicker/react` + `date-fns` (`zhCN`).
 */
export function TodayCalendarView({
  selectedDate,
  todayDate,
  mode,
  noteDates = EMPTY_DATE_SET,
  followupDates = EMPTY_DATE_SET,
  scheduleDates = EMPTY_DATE_SET,
  caldavConnectedCount,
  selectedDayEvents = [],
  onSelectDate,
  onChangeMode,
  onLogEventToNote,
  compact = false,
  idPrefix = "today-cal",
  className,
}: TodayCalendarViewProps) {
  const selectedKey = formatCalendarDateKey(selectedDate);
  const isToday = selectedKey === formatCalendarDateKey(todayDate);

  const heading = useMemo(
    () => format(selectedDate, mode === "day" ? "M月d日" : "yyyy年M月", { locale: zhCN }),
    [mode, selectedDate],
  );

  const weekDays = useMemo(() => {
    const start = startOfWeek(selectedDate, { weekStartsOn: 1 });
    return Array.from({ length: 7 }, (_, i) => addDays(start, i));
  }, [selectedDate]);

  const CustomDayButton = useMemo(() => {
    return function TodayDayButton(props: DayButtonProps) {
      const { day, modifiers, className: _ignored, children, ...btnProps } = props;
      const key = formatCalendarDateKey(day.date);
      const tone = resolveDotTone(key, followupDates, scheduleDates, noteDates);
      return (
        <button
          {...btnProps}
          type="button"
          data-date-key={key}
          data-today={modifiers.today ? "true" : "false"}
          data-selected={modifiers.selected ? "true" : "false"}
          data-outside={modifiers.outside ? "true" : "false"}
          className="today-day-btn"
        >
          <span className="today-day-num">{children}</span>
          <span className="today-dot-slot" aria-hidden="true">
            {tone && <span className={DOT_CLASS[tone]} />}
          </span>
        </button>
      );
    };
  }, [followupDates, scheduleDates, noteDates]);

  const showSchedule =
    selectedDayEvents.length > 0 && (caldavConnectedCount === undefined || caldavConnectedCount > 0);
  const activeDayDot = resolveDotTone(selectedKey, followupDates, scheduleDates, noteDates);
  const panelId = `${idPrefix}-panel`;

  return (
    <section aria-label="日历与日程" data-module="calendar" className={cn("min-w-0", className)}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1">
          <h2 className="truncate font-display text-ui font-heading text-ink tabular-nums">
            {heading}
          </h2>
          <div className="flex items-center">
            <button
              type="button"
              aria-label="上一周期"
              onClick={() => onSelectDate(shiftCalendarDate(selectedDate, mode, -1))}
              className="inline-flex size-7 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-hover hover:text-ink"
            >
              <CaretLeft size={14} />
            </button>
            <button
              type="button"
              aria-label="下一周期"
              onClick={() => onSelectDate(shiftCalendarDate(selectedDate, mode, 1))}
              className="inline-flex size-7 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-hover hover:text-ink"
            >
              <CaretRight size={14} />
            </button>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="日历视图切换"
          className="mat-segmented inline-flex shrink-0 items-center rounded-row p-0.5"
        >
          {MODE_TABS.map((tab) => {
            const active = mode === tab.mode;
            return (
              <button
                key={tab.mode}
                type="button"
                role="tab"
                id={`${idPrefix}-tab-${tab.mode}`}
                aria-selected={active}
                aria-controls={panelId}
                tabIndex={active ? 0 : -1}
                onClick={() => onChangeMode(tab.mode)}
                className={cn(
                  "h-6 min-w-7 rounded-control px-2 text-meta transition-colors",
                  active ? "bg-surface font-medium text-ink shadow-hairline" : "text-ink-3 hover:text-ink",
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      <div id={panelId} role="tabpanel" aria-labelledby={`${idPrefix}-tab-${mode}`} className="mt-3">
        {mode === "month" && (
          <DayPicker
            mode="single"
            selected={selectedDate}
            month={selectedDate}
            today={todayDate}
            locale={zhCN}
            weekStartsOn={1}
            showOutsideDays
            hideNavigation
            onSelect={(next) => {
              if (next) onSelectDate(next);
            }}
            onMonthChange={(nextMonth) => onSelectDate(nextMonth)}
            classNames={{
              root: "today-rdp",
              months: "today-rdp-months",
              month: "today-rdp-month",
              month_grid: "today-rdp-grid",
              weekdays: "today-rdp-weekdays",
              weekday: "today-rdp-weekday",
              week: "today-rdp-week",
              day: "today-rdp-day",
            }}
            components={{ MonthCaption: EmptyMonthCaption, DayButton: CustomDayButton }}
          />
        )}

        {mode === "week" && (
          <div className="today-week-grid" role="grid" aria-label="本周日期">
            {weekDays.map((day, idx) => {
              const key = formatCalendarDateKey(day);
              const selected = isSameDay(day, selectedDate);
              const dayIsToday = isSameDay(day, todayDate);
              const tone = resolveDotTone(key, followupDates, scheduleDates, noteDates);
              return (
                <button
                  key={key}
                  type="button"
                  data-date-key={key}
                  data-today={dayIsToday ? "true" : "false"}
                  data-selected={selected ? "true" : "false"}
                  aria-label={key}
                  aria-current={dayIsToday ? "date" : undefined}
                  aria-pressed={selected}
                  onClick={() => onSelectDate(day)}
                  className="today-day-btn"
                >
                  <span className="text-micro text-ink-4">{WEEKDAY_SHORT[idx]}</span>
                  <span className="today-day-num">{day.getDate()}</span>
                  <span className="today-dot-slot" aria-hidden="true">
                    {tone && <span className={DOT_CLASS[tone]} />}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {mode === "day" && (
          <div className="flex items-center justify-between gap-2 rounded-row bg-inset px-3 py-2 text-meta text-ink-2">
            <span className="tabular-nums">{format(selectedDate, "yyyy年M月d日 EEEE", { locale: zhCN })}</span>
            {activeDayDot && (
              <span className="inline-flex items-center gap-1.5 text-micro text-ink-3">
                <span className={DOT_CLASS[activeDayDot]} aria-hidden="true" />
                <span>
                  {activeDayDot === "followup" ? "有跟进" : activeDayDot === "schedule" ? "有日程" : "有随手记"}
                </span>
              </span>
            )}
          </div>
        )}

        {showSchedule && (
          <div
            data-schedule-section="true"
            className={cn("mt-4 border-t border-line-soft pt-3.5", compact && "mt-5 pt-4")}
          >
            <h3 className="mb-2 text-meta font-heading tracking-caps text-ink-3">
              {isToday ? "今日日程" : "当日日程"}
            </h3>
            <div className="flex flex-col gap-0.5">
              {selectedDayEvents.map((ev) => (
                <div key={ev.id} className="today-schedule-row">
                  <span className="shrink-0 font-mono text-meta text-accent-ink tabular-nums">
                    {ev.timeLabel}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-ui text-ink">{ev.title}</div>
                    <div className="truncate text-micro text-ink-4">{ev.accountLabel}</div>
                  </div>
                  {onLogEventToNote && (
                    <button
                      type="button"
                      onClick={() => onLogEventToNote(ev)}
                      className="today-schedule-log-btn inline-flex h-7 shrink-0 items-center gap-1 rounded-control px-2 text-micro text-accent-ink hover:bg-accent-tint"
                    >
                      <NotePencil size={12} />
                      <span>记入随手记</span>
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
