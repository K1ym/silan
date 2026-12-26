import { Calendar } from "./calendar.tsx";
export function DefaultCalendar() {
  return <Calendar mode="single" selected={new Date(2026, 11, 26)} />;
}
