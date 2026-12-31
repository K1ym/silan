import { ResizeHandle } from "./ResizeHandle.tsx";

export function ResizeHandleExample() {
  return (
    <div className="flex h-16 items-stretch border border-hairline rounded-card overflow-hidden">
      <div className="w-32 bg-studio p-2 text-micro text-ink-muted">左栏</div>
      <ResizeHandle
        orientation="vertical"
        ariaLabel="调整左栏宽度"
        onDragDelta={() => {}}
      />
      <div className="flex-1 bg-surface p-2 text-micro text-ink">主舞台</div>
    </div>
  );
}
