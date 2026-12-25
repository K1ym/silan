import { Icon } from "../../components/index.ts";
import { ArtifactRefCard } from "./ArtifactRefCard.tsx";

export function CompactAndPreviewVariants() {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {/* Locked #A4 = A default compact card with data-driven source icon */}
      <ArtifactRefCard
        kind="note"
        title="厨房报价对比"
        metaLabel="动态笔记 · 第 4 版 · 2 分钟前更新"
        sourceIcon={{ kind: "file_type", label: "动态笔记", iconNode: <Icon name="file-text" size="xs" /> }}
        onOpen={() => {}}
      />

      {/* Silent-hide verification: no sourceIcon -> zero empty 28x28 thumb slot */}
      <ArtifactRefCard
        kind="file"
        title="厨房报价单汇总.pdf（无源图标静默顺齐）"
        metaLabel="PDF 文档 · 942 KB · 4 家门店原件"
        sourceIcon={null}
        onOpen={() => {}}
      />

      {/* Preview variant for standalone offline-capable tools */}
      <ArtifactRefCard
        variant="preview"
        kind="surface"
        kindLabel="可运行成果 · 核价工具"
        badgeLabel="离线可用 · 第 6 版"
        offlineAvailable
        title="花材进货核价表"
        metaLabel="上次更新 · 今天 14:20"
        excerpt="已加入「运费 15 元」计算项，保留 2 份历史报价（¥240 / ¥375）与你手改的单价备注。"
        sourceIcon={{ kind: "file_type", label: "可运行表格", iconNode: <Icon name="grid" size="xs" /> }}
        onOpen={() => {}}
      />
    </div>
  );
}
