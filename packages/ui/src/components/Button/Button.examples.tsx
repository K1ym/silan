import { useState } from "react";
import { Icon } from "../Icon/Icon.tsx";
import { Button } from "./Button.tsx";
import { Kbd } from "./Kbd.tsx";

export function AllVariants() {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
      <Button variant="primary">保存笔记</Button>
      <Button variant="accent">同意本次</Button>
      <Button variant="secondary">导出副本</Button>
      <Button variant="ghost">稍后处理</Button>
      <Button variant="danger">彻底遗忘</Button>
      <Button variant="danger-ghost">移除目录</Button>
    </div>
  );
}

export function SizesAndOpticalPadding() {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
      <Button variant="primary" size="sm" leading={<Icon name="plus" size="xs" />}>
        新建条目
      </Button>
      <Button variant="primary" size="md" leading={<Icon name="plus" size="sm" />}>
        新建空间
      </Button>
      <Button variant="primary" size="lg" leading={<Icon name="plus" size="md" />}>
        创建动态笔记
      </Button>
      <Button variant="secondary" size="md" trailing={<Icon name="chevron-down" size="xs" />}>
        更多方式
      </Button>
    </div>
  );
}

export function PillWithShortcutsAndLoading() {
  const [loading, setLoading] = useState(false);

  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
      <Button variant="secondary" shape="pill" shortcut="Esc">
        取消
      </Button>
      <Button
        variant="accent"
        shape="pill"
        shortcut="↵"
        loading={loading}
        onClick={() => setLoading((prev) => !prev)}
      >
        同意本次
      </Button>
      <Button variant="secondary" onClick={() => setLoading((prev) => !prev)}>
        {loading ? "恢复常态" : "切换加载锁宽"}
      </Button>
      <Button variant="primary" disabled>
        禁用态
      </Button>
      <Kbd>⌘K</Kbd>
    </div>
  );
}
