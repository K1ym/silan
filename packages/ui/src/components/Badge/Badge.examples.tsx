import { Icon } from "../Icon/Icon.tsx";
import { Badge } from "./Badge.tsx";

export function PureTextEyebrowsAndRestrainedTags() {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 16, alignItems: "center" }}>
        <Badge variant="plain" tone="neutral" leading={<Icon name="clock" size="xs" />}>
          仅限本次
        </Badge>
        <Badge variant="plain" tone="accent" leading={<Icon name="calendar" size="xs" />}>
          7 天内有效 · 至 1 月 1 日到期
        </Badge>
        <Badge variant="plain" tone="warning" leading={<Icon name="repeat" size="xs" />}>
          持续有效 · 直到你撤销
        </Badge>
        <Badge variant="plain" tone="danger" leading={<Icon name="alert-triangle" size="xs" />}>
          立即发出 · 无法撤回
        </Badge>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <Badge variant="soft" tone="neutral" radius="tag">收件箱</Badge>
        <Badge variant="soft" tone="accent">已筛选 · 3</Badge>
        <Badge variant="soft" tone="success">已落盘</Badge>
        <Badge variant="soft" tone="warning">今日截止</Badge>
        <Badge variant="soft" tone="danger">已逾期 1 天</Badge>
        <Badge variant="outline">草稿</Badge>
        <Badge variant="outline">本地只读</Badge>
      </div>
    </div>
  );
}
