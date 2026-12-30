import { SegmentedControl } from "./SegmentedControl.tsx";

export function SegmentedControlExample() {
  return (
    <SegmentedControl
      ariaLabel="今天视图"
      value="calendar"
      onValueChange={() => {}}
      options={[
        { value: "calendar", label: "日历与每日页" },
        { value: "followups", label: "双向跟进", count: 3 },
      ]}
    />
  );
}
