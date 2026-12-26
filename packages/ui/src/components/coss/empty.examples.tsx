import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "./empty.tsx";
export function DefaultEmpty() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>还没有星标文档</EmptyTitle>
        <EmptyDescription>将常用笔记加入星标，方便随时直达。</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
