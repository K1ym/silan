import { Button } from "../Button/Button.tsx";
import { EmptyState } from "./EmptyState.tsx";

export function EmptyStateExample() {
  return (
    <EmptyState
      icon="layers"
      title="画布里还没有卡片"
      description="放入第一张想法卡片，或引用当前空间的动态笔记开始编排。"
      action={<Button variant="primary">新建卡片</Button>}
      secondaryAction={<Button variant="ghost">引用笔记</Button>}
    />
  );
}
