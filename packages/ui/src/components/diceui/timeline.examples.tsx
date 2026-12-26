import { Timeline, TimelineConnector, TimelineContent, TimelineDescription, TimelineDot, TimelineHeader, TimelineItem, TimelineTime, TimelineTitle } from "./timeline.tsx";
export function DefaultTimeline() {
  return (
    <Timeline activeIndex={1}>
      <TimelineItem>
        <TimelineDot /><TimelineConnector />
        <TimelineContent>
          <TimelineHeader><TimelineTitle>导入笔记</TimelineTitle><TimelineTime>09:00</TimelineTime></TimelineHeader>
          <TimelineDescription>完成本机加密索引。</TimelineDescription>
        </TimelineContent>
      </TimelineItem>
    </Timeline>
  );
}
