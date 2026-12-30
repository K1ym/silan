import { useCallback, useEffect, useMemo, useState } from "react";
import type { DailyCalendarDaySummary, DailyCalendarMonthSummary } from "@silan/contracts";
import { Badge, Button, ErrorBanner, Icon } from "@silan/ui/components";
import {
  getTodayCalendar,
  getTodayNoteByDate,
  upsertTodayNoteByDate,
} from "../transport/surface-today-api.ts";

export interface TodayCalendarSectionProps {
  readonly selectedDate?: string;
  readonly onSelectDate?: (date: string) => void;
  readonly onOpenNote: (noteId: string) => void;
  readonly openOnDateClick?: boolean;
  readonly refreshKey?: number;
  readonly compact?: boolean;
  readonly onToast?: (message: string) => void;
}

const WEEKDAY_HEADERS = ["一", "二", "三", "四", "五", "六", "日"] as const;

function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function toMonthKey(dateKey: string): string {
  return dateKey.slice(0, 7);
}

function shiftMonthKey(monthKey: string, delta: number): string {
  const [yStr, mStr] = monthKey.split("-");
  const y = Number(yStr) || new Date().getFullYear();
  const m = Number(mStr) || new Date().getMonth() + 1;
  const shifted = new Date(y, m - 1 + delta, 1);
  return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, "0")}`;
}

function formatMonthHeading(monthKey: string): string {
  const [yStr, mStr] = monthKey.split("-");
  return `${Number(yStr)}年${Number(mStr)}月`;
}

interface CalendarCell {
  readonly dateKey: string;
  readonly dayNum: number;
  readonly inCurrentMonth: boolean;
}

function buildMonthGrid(monthKey: string): CalendarCell[] {
  const [yStr, mStr] = monthKey.split("-");
  const year = Number(yStr) || new Date().getFullYear();
  const monthIdx = (Number(mStr) || 1) - 1;
  const firstOfMonth = new Date(year, monthIdx, 1);
  const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
  const mondayStartOffset = (firstOfMonth.getDay() + 6) % 7;

  const cells: CalendarCell[] = [];
  for (let i = mondayStartOffset - 1; i >= 0; i -= 1) {
    const d = new Date(year, monthIdx, -i);
    cells.push({ dateKey: toDateKey(d), dayNum: d.getDate(), inCurrentMonth: false });
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    const d = new Date(year, monthIdx, day);
    cells.push({ dateKey: toDateKey(d), dayNum: day, inCurrentMonth: true });
  }
  const trailing = (7 - (cells.length % 7)) % 7;
  for (let i = 1; i <= trailing; i += 1) {
    const d = new Date(year, monthIdx + 1, i);
    cells.push({ dateKey: toDateKey(d), dayNum: d.getDate(), inCurrentMonth: false });
  }
  return cells;
}

export function TodayCalendarSection({
  selectedDate,
  onSelectDate,
  onOpenNote,
  openOnDateClick,
  refreshKey = 0,
  compact = false,
  onToast,
}: TodayCalendarSectionProps) {
  const todayKey = useMemo(() => toDateKey(new Date()), []);
  const [internalDate, setInternalDate] = useState(selectedDate ?? todayKey);
  const activeDate = selectedDate ?? internalDate;

  const [visibleMonth, setVisibleMonth] = useState(() => toMonthKey(selectedDate ?? todayKey));
  const [calendarData, setCalendarData] = useState<DailyCalendarMonthSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openingDate, setOpeningDate] = useState<string | null>(null);

  const shouldOpenOnClick = openOnDateClick ?? onSelectDate === undefined;

  useEffect(() => {
    if (selectedDate) {
      setInternalDate(selectedDate);
      const nextMonth = toMonthKey(selectedDate);
      setVisibleMonth((cur) => (cur === nextMonth ? cur : nextMonth));
    }
  }, [selectedDate]);

  const loadMonth = useCallback(async (monthKey: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await getTodayCalendar(monthKey);
      setCalendarData(data);
    } catch (err) {
      setCalendarData(null);
      setError(err instanceof Error ? err.message : "加载月历失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMonth(visibleMonth);
  }, [visibleMonth, refreshKey, loadMonth]);

  const daySummaryMap = useMemo(() => {
    const map = new Map<string, DailyCalendarDaySummary>();
    for (const day of calendarData?.days ?? []) {
      map.set(day.date, day);
    }
    return map;
  }, [calendarData]);

  const cells = useMemo(() => buildMonthGrid(visibleMonth), [visibleMonth]);
  const activeSummary = daySummaryMap.get(activeDate) ?? null;

  const openOrCreateDailyNote = useCallback(
    async (dateKey: string) => {
      setOpeningDate(dateKey);
      setError(null);
      try {
        const snapshot = await getTodayNoteByDate(dateKey, { ensure: true });
        if (snapshot.note) {
          onOpenNote(snapshot.note.id);
          void loadMonth(toMonthKey(dateKey));
          return;
        }
        const created = await upsertTodayNoteByDate(dateKey, {
          title: `${dateKey} 每日页`,
          blocks: [{ kind: "paragraph", content: "" }],
        });
        onOpenNote(created.note.id);
        void loadMonth(toMonthKey(dateKey));
      } catch (err) {
        const msg = err instanceof Error ? err.message : "打开每日页失败";
        setError(msg);
        onToast?.(`打开每日页失败：${msg}`);
      } finally {
        setOpeningDate(null);
      }
    },
    [loadMonth, onOpenNote, onToast],
  );

  const handleDateClick = (dateKey: string) => {
    setInternalDate(dateKey);
    const clickedMonth = toMonthKey(dateKey);
    if (clickedMonth !== visibleMonth) {
      setVisibleMonth(clickedMonth);
    }
    onSelectDate?.(dateKey);
    if (shouldOpenOnClick) {
      void openOrCreateDailyNote(dateKey);
    }
  };

  return (
    <section aria-label="月历切换" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            aria-label="上个月"
            onClick={() => setVisibleMonth((m) => shiftMonthKey(m, -1))}
          >
            <Icon name="chevronLeft" size="sm" />
          </Button>
          <span className="text-caption font-semibold text-ink tabular-nums px-1">
            {formatMonthHeading(visibleMonth)}
          </span>
          <Button
            variant="ghost"
            size="icon"
            aria-label="下个月"
            onClick={() => setVisibleMonth((m) => shiftMonthKey(m, 1))}
          >
            <Icon name="chevronRight" size="sm" />
          </Button>
        </div>

        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            setVisibleMonth(toMonthKey(todayKey));
            setInternalDate(todayKey);
            onSelectDate?.(todayKey);
          }}
        >
          回到今天
        </Button>
      </div>

      {error ? (
        <ErrorBanner
          title="月历读取异常"
          message={error}
          onRetry={() => void loadMonth(visibleMonth)}
          onDismiss={() => setError(null)}
        />
      ) : null}

      <div className="grid grid-cols-7 gap-1 text-center">
        {WEEKDAY_HEADERS.map((label) => (
          <div key={label} className="py-1 text-micro font-medium text-ink-muted">
            {label}
          </div>
        ))}
        {cells.map((cell) => {
          const summary = daySummaryMap.get(cell.dateKey);
          const isSelected = cell.dateKey === activeDate;
          const isToday = cell.dateKey === todayKey;
          const hasNote = summary?.hasNote === true;
          const followupCount = summary?.followupCount ?? 0;
          const isOpening = openingDate === cell.dateKey;
          const ariaParts = [cell.dateKey];
          if (hasNote) ariaParts.push("已有每日页");
          if (followupCount > 0) ariaParts.push(`${followupCount} 项跟进`);

          return (
            <button
              key={cell.dateKey}
              type="button"
              disabled={isOpening}
              aria-label={ariaParts.join("，")}
              aria-pressed={isSelected}
              aria-current={isToday ? "date" : undefined}
              onClick={() => handleDateClick(cell.dateKey)}
              className={`rounded-sm flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer tabular-nums ${
                compact ? "py-1" : "py-2"
              } ${
                isSelected
                  ? "bg-accent text-accent-fg font-semibold"
                  : isToday
                    ? "bg-accent-soft text-accent-text font-semibold"
                    : cell.inCurrentMonth
                      ? "text-ink hover:bg-surface-hover"
                      : "text-ink-muted opacity-50 hover:bg-surface-hover"
              }`}
            >
              <span className="text-caption leading-none">{cell.dayNum}</span>
              <span className="h-2 inline-flex items-center justify-center gap-1">
                {hasNote ? (
                  <span
                    aria-hidden="true"
                    className={`size-1 rounded-pill ${isSelected ? "bg-accent-fg" : "bg-accent"}`}
                  />
                ) : null}
                {followupCount > 0 ? (
                  <span
                    aria-hidden="true"
                    className={`size-1 rounded-pill ${isSelected ? "bg-accent-fg" : "bg-confirm-dot"}`}
                  />
                ) : null}
              </span>
            </button>
          );
        })}
      </div>

      <div className="pt-2 border-t border-hairline flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="text-micro font-medium text-ink tabular-nums">{activeDate}</span>
          {activeSummary?.hasNote ? (
            <Badge tone="accent" size="xs">
              已有每日页
            </Badge>
          ) : (
            <Badge tone="neutral" size="xs">
              {loading ? "加载中" : "未创建"}
            </Badge>
          )}
          {activeSummary && activeSummary.followupCount > 0 ? (
            <Badge tone="confirm" size="xs">
              {activeSummary.followupCount} 项跟进
            </Badge>
          ) : null}
        </div>

        <Button
          variant="secondary"
          size="xs"
          disabled={openingDate !== null}
          onClick={() => void openOrCreateDailyNote(activeDate)}
        >
          {openingDate === activeDate
            ? "打开中…"
            : activeSummary?.hasNote
              ? "打开当日纸面"
              : "创建当日纸面"}
        </Button>
      </div>
    </section>
  );
}
