import { Icon } from "../../components/index.ts";
import { HonestReceipt } from "./HonestReceipt.tsx";

export function AllFourHonestStates() {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <HonestReceipt
        receiptKind="outcome_unknown"
        statusTag="outcome_unknown"
        committedLine="本地草稿「退换货说明」已保存。"
        committedSourceIcon={{ kind: "file_type", label: "动态笔记", iconNode: <Icon name="file-text" size="xs" /> }}
        remainingLine="外部邮件发送在中途断开，结果尚未确认。已停用自动重试，请先查看发件箱再决定。"
        replayForbidden
        replayForbiddenReason="外部效应状态未明，禁止盲目重放以避免重复发送。"
        artifactAction={{ label: "打开原件", onOpen: () => {} }}
        recoveryActions={[
          { id: "outbox", label: "查看发件箱", variant: "secondary", onSelect: () => {} },
          { id: "takeover", label: "人工接手", variant: "ghost", onSelect: () => {} },
        ]}
      />

      <HonestReceipt
        receiptKind="partial"
        statusTag="partial"
        committedLine="已整理并保存「客厅预算表」与「橱柜对比」至第 4 版。"
        remainingLine="安装费往来邮件查验因网络断开未能完成，未自动重试。"
        replayForbidden={false}
        artifactAction={{ label: "打开原件", onOpen: () => {} }}
        recoveryActions={[
          { id: "retry-rem", label: "仅重跑剩余步骤", variant: "secondary", onSelect: () => {} },
        ]}
      />

      <HonestReceipt
        receiptKind="rejected"
        statusTag="rejected"
        committedLine="「6 月花材补货单」本地草稿与比价记录已保存。"
        remainingLine="按你的决定，未发送邮件，全部内容安全保留在草稿中。"
        replayForbidden={false}
        artifactAction={{ label: "打开草稿", onOpen: () => {} }}
      />

      <HonestReceipt
        receiptKind="interrupted"
        statusTag="interrupted"
        committedLine="此前已保存的 2 处笔记更新完好保留。"
        remainingLine="应用刚重新启动，剩余步骤已停在断点，未自动续跑。"
        replayForbidden={false}
        recoveryActions={[
          { id: "resume", label: "从断点继续", variant: "primary", onSelect: () => {} },
          { id: "manual", label: "人工接手", variant: "ghost", onSelect: () => {} },
        ]}
      />
    </div>
  );
}
