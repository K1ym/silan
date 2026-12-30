import { FloatingSidePanel } from "./FloatingSidePanel.tsx";

export function FloatingSidePanelExample() {
  return (
    <div className="h-[260px] bg-studio flex justify-end">
      <FloatingSidePanel open onOpenChange={() => {}} title="文档样式与大纲" width="sm">
        <div className="p-4 text-xs text-ink-secondary">桌面端独立悬浮圆角右侧面板</div>
      </FloatingSidePanel>
    </div>
  );
}
