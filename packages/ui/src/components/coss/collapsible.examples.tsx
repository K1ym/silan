import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "./collapsible.tsx";
export function DefaultCollapsible() {
  return (
    <Collapsible defaultOpen>
      <CollapsibleTrigger>查看详细来源</CollapsibleTrigger>
      <CollapsiblePanel>引用自 2026-12-26 晨间计划。</CollapsiblePanel>
    </Collapsible>
  );
}
