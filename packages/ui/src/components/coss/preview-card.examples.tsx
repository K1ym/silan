import { HoverCard, HoverCardContent, HoverCardTrigger } from "./preview-card.tsx";
export function DefaultPreviewCard() {
  return (
    <HoverCard>
      <HoverCardTrigger render={<span className="underline cursor-pointer">悬停查看引用</span>} />
      <HoverCardContent>来自「春季计划」第 2 节原文摘录。</HoverCardContent>
    </HoverCard>
  );
}
