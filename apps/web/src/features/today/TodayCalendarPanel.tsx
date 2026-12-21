import { useMemo } from "react";
import { shiftCalendarDate, TodayCalendarView } from "@silan/ui/workspace";
import type { TodayCalendarMode } from "@/lib/v055Contracts";
import type { TodayScheduleEvent } from "@/features/today/todaySchedule";

export { shiftCalendarDate };

export interface TodayCalendarPanelProps {
  selectedDate: Date;
  todayDate: Date;
  mode: TodayCalendarMode;
  noteDates: ReadonlySet<string>;
  followupDates: ReadonlySet<string>;
  scheduleDates: ReadonlySet<string>;
  caldavConnectedCount: number;
  selectedDayEvents: readonly TodayScheduleEvent[];
  onSelectDate: (date: Date) => void;
  onChangeMode: (mode: TodayCalendarMode) => void;
  onLogEventToNote?: (event: TodayScheduleEvent) => void;
  compact?: boolean;
}

/** Thin domain wrapper over `@silan/ui/workspace` `TodayCalendarView`. */
export function TodayCalendarPanel({
  selectedDate,
  todayDate,
  mode,
  noteDates,
  followupDates,
  scheduleDates,
  caldavConnectedCount,
  selectedDayEvents,
  onSelectDate,
  onChangeMode,
  onLogEventToNote,
  compact = false,
}: TodayCalendarPanelProps) {
  const eventById = useMemo(
    () => new Map(selectedDayEvents.map((ev) => [ev.id, ev])),
    [selectedDayEvents],
  );

  return (
    <TodayCalendarView
      selectedDate={selectedDate}
      todayDate={todayDate}
      mode={mode}
      noteDates={noteDates}
      followupDates={followupDates}
      scheduleDates={scheduleDates}
      caldavConnectedCount={caldavConnectedCount}
      selectedDayEvents={selectedDayEvents}
      onSelectDate={onSelectDate}
      onChangeMode={onChangeMode}
      onLogEventToNote={
        onLogEventToNote
          ? (ev) => {
              const full = eventById.get(ev.id);
              if (full) onLogEventToNote(full);
            }
          : undefined
      }
      compact={compact}
    />
  );
}
