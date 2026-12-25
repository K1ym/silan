import { useState } from "react";
import { Button, Icon } from "../../components/index.ts";
import { ArtifactRefCard } from "../ArtifactRefCard/ArtifactRefCard.tsx";
import { PyramidReport } from "./PyramidReport.tsx";

export function OffPagePyramidSummary() {
  const [showPending, setShowPending] = useState(true);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <Button size="sm" variant="secondary" onClick={() => setShowPending((prev) => !prev)}>
          {showPending ? "隐藏第 3 层待决项" : "显示第 3 层待决项"}
        </Button>
      </div>

      <PyramidReport
        eyebrowMeta={{ label: "离页完成汇报", elapsedLabel: "耗时 2m 14s" }}
        headline={
          <>
            已核对完 4 家橱柜报价，总价区间在 <strong>¥18,400–¥22,900</strong>
            ，最低方案比你的预期预算低 <strong>¥1,600</strong>，完整对比已写入「厨房报价对比」。
          </>
        }
        artifactRefsSlot={
          <ArtifactRefCard
            variant="compact"
            kind="note"
            title="厨房报价对比"
            metaLabel="动态笔记 · 第 4 版 · 2 分钟前更新"
            sourceIcon={{ kind: "file_type", label: "动态笔记", iconNode: <Icon name="file-text" size="xs" /> }}
            onOpen={() => {}}
          />
        }
        evidenceBullets={[
          {
            id: "b1",
            lead: "板材差异",
            text: "只有「松木工坊」默认含防潮层，其余三家需加价 ¥800–¥1,200。",
          },
          {
            id: "b2",
            lead: "工期提醒",
            text: "你上周定下 6 月 15 日前完工，「明远家居」排期 35 天存在超期风险。",
          },
          {
            id: "b3",
            lead: "未计入项",
            text: "四份报价均未包含旧橱柜拆除费，建议按 ¥600 预留。",
          },
        ]}
        pendingDecision={
          showPending
            ? {
                label: "待决定项（1）",
                prompt: "给两家候选门店的补充询问邮件已放进草稿箱，尚未发送，需要时可直接确认发出。",
                urgency: "when_convenient",
                actionSlot: (
                  <Button size="sm" variant="secondary">
                    查看草稿箱
                  </Button>
                ),
              }
            : null
        }
      />
    </div>
  );
}
