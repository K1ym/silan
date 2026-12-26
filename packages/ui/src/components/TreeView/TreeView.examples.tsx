import { TreeView, type TreeNode } from "./TreeView.tsx";

const DEMO_NODES: readonly TreeNode[] = [
  {
    id: "space-travel",
    label: "秋季京都旅行",
    badge: "3",
    children: [
      { id: "doc-plan", label: "五日路线总览" },
      { id: "doc-cafe", label: "清晨咖啡馆清单" },
      { id: "doc-budget", label: "交通与住宿预算" },
    ],
  },
  {
    id: "space-reading",
    label: "阅读与年终复盘",
    badge: "2",
    children: [
      { id: "doc-notes", label: "长文摘录合集" },
      { id: "doc-review", label: "2026 年度复盘" },
    ],
  },
];

export function DefaultTreeView() {
  return (
    <TreeView
      nodes={DEMO_NODES}
      defaultExpandedIds={["space-travel"]}
      defaultSelectedId="doc-plan"
      onAddChild={() => {}}
      onMoreAction={() => {}}
    />
  );
}
