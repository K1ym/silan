import { useState } from "react";
import { FourControlsBoundaryBar } from "./FourControlsBoundaryBar.tsx";

export function FourControlsSemanticMatrix() {
  const [feedback, setFeedback] = useState("点击任一控制卡片，验证停止、撤权、撤回与彻底遗忘的独立边界。");

  return (
    <FourControlsBoundaryBar
      actions={[
        {
          kind: "stop",
          label: "停止任务",
          timingBadge: "即时生效",
          effectSummary: "中止后续步骤，此前已保存的 2 处改动完好保留。",
          boundaryNote: "边界：切页、刷新或断网不会触发停止。",
          triggerLabel: "试停任务",
          enabled: true,
          onTrigger: () => setFeedback("已即时停止后续步骤，已保存的 2 处修改完好保留。"),
        },
        {
          kind: "revoke",
          label: "收回权限",
          timingBadge: "撤权即停",
          effectSummary: "停掉在跑任务并阻断未来目录修改，不再自动续跑。",
          boundaryNote: "边界：只管未来权限，不自动回滚已存文件。",
          triggerLabel: "查看撤权边界",
          enabled: true,
          onTrigger: () => setFeedback("收回目录权限会同步中止在跑任务，此前已存文件原样保留。"),
        },
        {
          kind: "undo",
          label: "撤回本次修改",
          timingBadge: "保护手改",
          effectSummary: "恢复第 1 份报价；第 2 份含你的手动修改，原样保留并提示冲突。",
          boundaryNote: "边界：不对不可逆外发假装撤回。",
          triggerLabel: "试演撤回",
          enabled: true,
          onTrigger: () => setFeedback("第 1 份报价已恢复；第 2 份含人工手改，已原样保留。"),
        },
        {
          kind: "forget",
          label: "彻底遗忘",
          timingBadge: "不可逆",
          effectSummary: "物理清理受控范围原件、索引、派生记忆与本地快照。",
          boundaryNote: "边界：区分可唤醒的「归档」，不含已外发副本。",
          triggerLabel: "查看清理边界",
          enabled: true,
          onTrigger: () => setFeedback("彻底遗忘须经独立安全焦点确认框，且初始焦点强制锁定「取消」。"),
        },
      ]}
      feedbackSlot={
        <div
          style={{
            padding: "10px 12px",
            borderRadius: "var(--radius-md)",
            backgroundColor: "var(--color-bg-elevated)",
            boxShadow: "var(--shadow-sm)",
            fontSize: 12.5,
            lineHeight: "18px",
            color: "var(--color-text-secondary)",
          }}
        >
          {feedback}
        </div>
      }
    />
  );
}
