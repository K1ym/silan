import { DatePicker, DateRangePicker } from "./DatePicker.tsx";

export function DefaultDatePicker() {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <DatePicker defaultValue={new Date(2026, 11, 26)} />
      <DateRangePicker defaultValue={{ from: new Date(2026, 11, 20), to: new Date(2026, 11, 26) }} />
    </div>
  );
}
