import { Badge } from "./Badge.tsx";

export function BadgeTonesExample() {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge tone="neutral">草稿</Badge>
      <Badge tone="accent" icon="sparkles">
        Silan 协同
      </Badge>
      <Badge tone="confirm" dot>
        等待确认
      </Badge>
      <Badge tone="success" dot>
        已验证
      </Badge>
      <Badge tone="danger" size="xs">
        需处理
      </Badge>
    </div>
  );
}
