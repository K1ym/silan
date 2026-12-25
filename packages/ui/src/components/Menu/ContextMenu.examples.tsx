import { useState } from "react";
import { Icon } from "../Icon/Icon.tsx";
import { ContextMenu } from "./ContextMenu.tsx";

export function RightClickTargetZone() {
  const [selected, setSelected] = useState("在下方区域右键或按 Shift+F10 唤出菜单");

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger>
        <div
          tabIndex={0}
          style={{
            padding: "16px 18px",
            borderRadius: "var(--radius-lg)",
            backgroundColor: "var(--color-bg-subtle)",
            boxShadow: "inset 0 0 0 var(--hairline) var(--color-border-strong)",
            cursor: "context-menu",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
          }}
        >
          <span style={{ fontSize: 13 }}>右键点击此卡片（动态笔记：厨房报价对比）</span>
          <span style={{ fontSize: 12, color: "var(--color-text-tertiary)" }}>{selected}</span>
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content>
          <ContextMenu.Item leading={<Icon name="external-link" size="sm" />} onSelect={() => setSelected("已打开原件")}>
            打开原件
          </ContextMenu.Item>
          <ContextMenu.Item leading={<Icon name="copy" size="sm" />} onSelect={() => setSelected("已复制链接")}>
            复制内部引用
          </ContextMenu.Item>
          <ContextMenu.Item leading={<Icon name="archive" size="sm" />} onSelect={() => setSelected("已移入归档")}>
            移入归档
          </ContextMenu.Item>
          <ContextMenu.Separator />
          <ContextMenu.Item tone="danger" leading={<Icon name="trash-2" size="sm" />} onSelect={() => setSelected("准备彻底遗忘")}>
            彻底遗忘
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
