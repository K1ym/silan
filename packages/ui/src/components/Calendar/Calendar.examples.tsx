import { Calendar } from "./Calendar.tsx";

export function CalendarExample() {
  return <Calendar selected={new Date("2026-12-29T00:00:00Z")} onSelect={() => {}} />;
}
