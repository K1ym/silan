import { ContextMenu } from "./ContextMenu.tsx";

export function ContextMenuExample() {
  return (
    <ContextMenu
      items={[
        { id: "open-split", label: "在右侧分屏协作", icon: "columns", onSelect: () => {} },
        { id: "rename", label: "重命名", icon: "pencil", shortcut: "F2", onSelect: () => {} },
        { id: "duplicate", label: "创建副本", icon: "files", shortcut: "Ctrl+D", onSelect: () => {} },
        {
          id: "delete",
          label: "删除",
          icon: "trash",
          shortcut: "Del",
          danger: true,
          separatorBefore: true,
          onSelect: () => {},
        },
      ]}
    >
      <div className="rounded-control border border-hairline bg-surface px-3 py-2 text-caption text-ink">
        右键点击此处查看上下文菜单
      </div>
    </ContextMenu>
  );
}
