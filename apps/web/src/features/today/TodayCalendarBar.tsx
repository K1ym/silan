import { Button, Icon, IconButton, SegmentedControl } from "@silan/ui";
import { cx } from "@silan/ui/foundation";
import type { DailyCalendarDaySummary, DailyDateKey, DailyMonthKey } from "../../transport/w3a-types.ts";
import {
  formatDateHeading,
  formatMonthHeading,
  formatWeekdayShort,
  getMonthGridDates,
  getSurroundingDates,
  getWeekDates,
  shiftDateKey,
  shiftMonthKey,
  type TodayCalendarGranularity,
} from "./today-helpers.ts";

export interface TodayCalendarBarProps {
  todayKey: DailyDateKey;
  selectedDate: DailyDateKey;
  visibleMonth: DailyMonthKey;
  granularity: TodayCalendarGranularity;
  daySummaries: Readonly<Record<string, DailyCalendarDaySummary>>;
  onGranularityChange: (granularity: TodayCalendarGranularity) => void;
  onSelectDate: (dateKey: DailyDateKey) => void;
  onChangeMonth: (monthKey: DailyMonthKey) => void;
}

const WEEKDAY_HEADERS = ["一", "二", "三", "四", "五", "六", "日"] as const;

export function TodayCalendarBar({
  todayKey,
  selectedDate,
  visibleMonth,
  granularity,
  daySummaries,
  onGranularityChange,
  onSelectDate,
  onChangeMonth,
}: TodayCalendarBarProps) {
  const handleStep = (direction: -1 | 1) => {
    if (granularity === "month") {
      onChangeMonth(shiftMonthKey(visibleMonth, direction));
      return;
    }
    const delta = granularity === "week" ? direction * 7 : direction;
    const nextDate = shiftDateKey(selectedDate, delta);
    onSelectDate(nextDate);
  };

  const renderActivityDots = (dateKey: DailyDateKey) => {
    const info = daySummaries[dateKey];
    if (!info) return <span className="w3a-cal-dots" aria-hidden="true" />;
    const hasNoteOrWiki = info.hasNote || info.wikiUpdateCount > 0;
    const hasMemoryOrFollowup = info.memoryCount > 0 || info.followupCount > 0;
    return (
      <span className="w3a-cal-dots" aria-hidden="true">
        {hasNoteOrWiki ? <span className="w3a-cal-dot w3a-cal-dot-accent" /> : null}
        {hasMemoryOrFollowup ? <span className="w3a-cal-dot" /> : null}
      </span>
    );
  };

  const stripDates =
    granularity === "day"
      ? getSurroundingDates(selectedDate)
      : granularity === "week"
        ? getWeekDates(selectedDate)
        : [];
  const monthCells = granularity === "month" ? getMonthGridDates(visibleMonth) : [];

  return (
    <section className="wb-section-card" aria-label="日历与日迹回溯" data-today-calendar="">
      <div className="w3a-cal-head">
        <div className="w3a-row-nowrap">
          <div className="w3a-cal-nav">
            <IconButton
              size="sm"
              aria-label={granularity === "month" ? "上个月" : granularity === "week" ? "上一周" : "前一天"}
              onClick={() => handleStep(-1)}
            >
              <Icon name="arrow-left" size="xs" />
            </IconButton>
            <IconButton
              size="sm"
              aria-label={granularity === "month" ? "下个月" : granularity === "week" ? "下一周" : "后一天"}
              onClick={() => handleStep(1)}
            >
              <Icon name="arrow-right" size="xs" />
            </IconButton>
          </div>
          <span className="w3a-card-title w3a-tabular">
            {granularity === "month" ? formatMonthHeading(visibleMonth) : formatDateHeading(selectedDate)}
          </span>
        </div>

        <div className="w3a-row-nowrap">
          {selectedDate !== todayKey ? (
            <Button size="sm" variant="ghost" onClick={() => onSelectDate(todayKey)}>
              回到今天
            </Button>
          ) : null}
          <SegmentedControl
            size="sm"
            variant="floating"
            value={granularity}
            onValueChange={(v) => {
              if (v === "day" || v === "week" || v === "month") onGranularityChange(v);
            }}
            aria-label="日历回溯视图"
          >
            <SegmentedControl.Item value="day">日</SegmentedControl.Item>
            <SegmentedControl.Item value="week">周</SegmentedControl.Item>
            <SegmentedControl.Item value="month">月</SegmentedControl.Item>
          </SegmentedControl>
        </div>
      </div>

      {granularity !== "month" ? (
        <div className="w3a-cal-strip" role="listbox" aria-label="按日选择日期">
          {stripDates.map((dateKey) => {
            const isSelected = dateKey === selectedDate;
            const isToday = dateKey === todayKey;
            const dayNum = Number(dateKey.slice(8, 10));
            return (
              <button
                key={dateKey}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-cal-date={dateKey}
                className={cx("w3a-cal-day", isToday && "is-today", isSelected && "is-selected")}
                onClick={() => onSelectDate(dateKey)}
              >
                <span className="w3a-cal-day-weekday">{formatWeekdayShort(dateKey)}</span>
                <span>{dayNum}</span>
                {renderActivityDots(dateKey)}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="w3a-stack-sm">
          <div className="w3a-cal-weekdays" aria-hidden="true">
            {WEEKDAY_HEADERS.map((w) => (
              <span key={w}>{w}</span>
            ))}
          </div>
          <div className="w3a-cal-strip" role="group" aria-label="月度日迹日期">
            {monthCells.map(({ dateKey, inMonth }) => {
              const isSelected = dateKey === selectedDate;
              const isToday = dateKey === todayKey;
              const dayNum = Number(dateKey.slice(8, 10));
              return (
                <button
                  key={dateKey}
                  type="button"
                  data-cal-date={dateKey}
                  aria-pressed={isSelected}
                  className={cx(
                    "w3a-cal-day",
                    !inMonth && "is-outside",
                    isToday && "is-today",
                    isSelected && "is-selected",
                  )}
                  onClick={() => onSelectDate(dateKey)}
                >
                  <span>{dayNum}</span>
                  {renderActivityDots(dateKey)}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
