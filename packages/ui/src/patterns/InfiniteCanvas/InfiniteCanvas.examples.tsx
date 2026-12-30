import { InfiniteCanvas } from "./InfiniteCanvas.tsx";

export function InfiniteCanvasExample() {
  return (
    <div className="h-96 w-full rounded-card border border-hairline overflow-hidden bg-surface">
      <InfiniteCanvas
        nodes={[
          {
            id: "g1",
            kind: "group",
            x: 24,
            y: 24,
            width: 520,
            height: 220,
            label: "冬季刊策划分组",
          },
          {
            id: "n1",
            kind: "note",
            x: 48,
            y: 72,
            width: 210,
            height: 120,
            label: "封面打样方案",
            data: { summary: "250g 哑光美术纸 · 周一上午" },
          },
          {
            id: "n2",
            kind: "text",
            x: 300,
            y: 72,
            width: 210,
            height: 120,
            label: "印厂报价核对",
            data: { summary: "对比两家报价单与交期" },
          },
        ]}
        edges={[
          {
            id: "e1",
            fromNode: "n1",
            toNode: "n2",
            fromSide: "right",
            toSide: "left",
            label: "关联报价",
          },
        ]}
        renderNode={(node) => (
          <div className="space-y-1">
            <div className="text-caption font-semibold text-ink">
              {node.label ?? "卡片"}
            </div>
            <p className="text-micro text-ink-secondary">
              {typeof node.data === "object" && node.data && "summary" in node.data
                ? String((node.data as { summary?: unknown }).summary ?? "")
                : ""}
            </p>
          </div>
        )}
      />
    </div>
  );
}
