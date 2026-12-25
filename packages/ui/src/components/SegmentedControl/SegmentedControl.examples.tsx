import { useState } from "react";
import { SegmentedControl } from "./SegmentedControl.tsx";

export function FloatingAndRecessed() {
  const [view, setView] = useState("today");
  const [scope, setScope] = useState("all");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, alignItems: "flex-start" }}>
      <SegmentedControl
        variant="floating"
        aria-label="日程视图切换"
        value={view}
        onValueChange={setView}
      >
        <SegmentedControl.Item value="inbox">收件箱</SegmentedControl.Item>
        <SegmentedControl.Item value="today">今天</SegmentedControl.Item>
        <SegmentedControl.Item value="upcoming">即将到来</SegmentedControl.Item>
        <SegmentedControl.Item value="all">全部</SegmentedControl.Item>
      </SegmentedControl>

      <SegmentedControl
        variant="recessed"
        size="sm"
        aria-label="事项筛选"
        value={scope}
        onValueChange={setScope}
      >
        <SegmentedControl.Item value="all">全部事项</SegmentedControl.Item>
        <SegmentedControl.Item value="week">本周安排</SegmentedControl.Item>
        <SegmentedControl.Item value="done">已完成</SegmentedControl.Item>
      </SegmentedControl>
    </div>
  );
}
