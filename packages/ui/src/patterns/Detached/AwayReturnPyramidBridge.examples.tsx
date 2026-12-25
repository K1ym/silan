import { useState } from "react";
import { Button, Icon } from "../../components/index.ts";
import { AwayReturnPyramidBridge } from "./AwayReturnPyramidBridge.tsx";

export function AwayReturnReportWithDirectBridge() {
  const [urgent, setUrgent] = useState(false);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Button size="sm" variant="secondary" onClick={() => setUrgent((prev) => !prev)}>
          {urgent ? "切回常规离页汇报" : "切换：待确认直通呈现"}
        </Button>
      </div>

      <AwayReturnPyramidBridge
        eyebrowMeta={{ label: "离页完成汇报", elapsedLabel: "耗时 2 分 14 秒" }}
        immediateApprovalBypass={urgent}
        immediateApprovalPrompt="给两家候选门店的补充询问邮件需你确认后才会发出。"
        onJumpImmediateApproval={() => {}}
        headline={
          <>
            已核对完 4 家橱柜报价，总价区间 <strong>¥18,400–¥22,900</strong>，比你的预期预算低{" "}
            <strong>¥1,600</strong>；完整对比与未计入的拆旧费提醒已写入原笔记。
          </>
        }
        artifacts={[
          {
            kind: "note",
            id: "note-kitchen-quotes",
            title: "厨房报价对比",
            metaLabel: "动态笔记 · 第 4 版 · 2 分钟前更新",
            sourceIcon: { kind: "file_type", label: "动态笔记", iconNode: <Icon name="file-text" size="xs" /> },
          },
        ]}
        onOpenArtifact={() => {}}
        evidenceBullets={[
          {
            id: "eb-1",
            lead: "板材防潮层差异",
            text: "只有「松木工坊」默认含防潮层，其余三家需另加 ¥800–¥1,200。",
          },
          {
            id: "eb-2",
            lead: "工期约束提醒",
            text: "按你上周定下的 6 月 15 日完工期限，「明远家居」35 天排期存在超期风险。",
          },
          {
            id: "eb-3",
            lead: "未计入项提醒",
            text: "四份报价均未包含旧橱柜拆旧费，建议先按 ¥600 预留。",
          },
        ]}
        pendingDecision={{
          label: "唯一待决定项",
          prompt: "给两家候选门店的补充询问邮件已放进草稿箱，尚未发送。",
          urgency: urgent ? "immediate_approval" : "when_convenient",
          actionSlot: (
            <Button size="sm" variant="secondary">
              查看草稿箱
            </Button>
          ),
        }}
      />
    </div>
  );
}
