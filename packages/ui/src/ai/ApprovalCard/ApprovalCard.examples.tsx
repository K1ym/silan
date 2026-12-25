import { useState } from "react";
import { Button, Icon } from "../../components/index.ts";
import {
  ApprovalCard,
  type ApprovalDecisionState,
  type ApprovalTermOverridePreset,
} from "./ApprovalCard.tsx";

export function FourTierApprovalMatrix() {
  const [c1State, setC1State] = useState<ApprovalDecisionState>("pending");
  const [c2State, setC2State] = useState<ApprovalDecisionState>("pending");
  const [c2Preset, setC2Preset] = useState<ApprovalTermOverridePreset>("7d");
  const [c3State, setC3State] = useState<ApprovalDecisionState>("pending");
  const [c4State, setC4State] = useState<ApprovalDecisionState>("pending");

  const resetAll = () => {
    setC1State("pending");
    setC2State("pending");
    setC2Preset("7d");
    setC3State("pending");
    setC4State("pending");
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Button size="sm" variant="secondary" onClick={resetAll}>
          复位 4 张确认卡
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setC2State("stale")}>
          模拟卡 2 过期失效（409 stale）
        </Button>
      </div>

      {/* Tier 1: once_this_turn */}
      <ApprovalCard
        fiberId="fiber-c1"
        decisionState={c1State}
        horizon={{ kind: "once_this_turn", scopeLabel: "读书笔记", targetCount: 2 }}
        allowInPlaceTermOverride
        proposedPreset="once_this_turn"
        referenceDateIso="2026-12-25"
        question="允许 Silan 本次修改「读书笔记」中的 2 篇草稿？"
        detailsSlot="涉及文件：「阅读摘录-第3章.md」「书评草稿.md」· 仅限当前回合写入，不包含删除或对外发送。"
        onApprove={() => setC1State("settled")}
        onApproveOnceFallback={() => setC1State("settled")}
        onReject={() => setC1State("rejected")}
      />

      {/* Tier 2: finite (6-preset concentric in-place override) */}
      <ApprovalCard
        fiberId="fiber-c2"
        decisionState={c2State}
        horizon={{ kind: "finite" }}
        allowInPlaceTermOverride
        proposedPreset="7d"
        selectedPreset={c2Preset}
        referenceDateIso="2026-12-25"
        question="允许 Silan 直接整理「春季备考」目录？"
        detailsSlot="范围：本地目录「春季备考」读写与归类 · 不含对外发送或付款 · 到期后自动恢复逐次确认。"
        onTermOverrideChange={(next) => setC2Preset(next)}
        onApprove={() => setC2State("settled")}
        onApproveOnceFallback={() => setC2State("settled")}
        onReject={() => setC2State("rejected")}
      />

      {/* Tier 3: until_revoked */}
      <ApprovalCard
        fiberId="fiber-c3"
        decisionState={c3State}
        horizon={{ kind: "until_revoked" }}
        allowInPlaceTermOverride
        proposedPreset="until_revoked"
        referenceDateIso="2026-12-25"
        question="允许 Silan 持续整理「花店进货单」目录？"
        detailsSlot="范围：本地目录「花店进货单」读写与核价更新 · 可随时在「隐私与权限」一键收回。"
        onApprove={() => setC3State("settled")}
        onApproveOnceFallback={() => setC3State("settled")}
        onReject={() => setC3State("rejected")}
      />

      {/* Tier 4: irreversible_immediate (locked no-override, no Enter shortcut, #A2 = A Cerulean, real purchase amount) */}
      <ApprovalCard
        fiberId="fiber-c4"
        decisionState={c4State}
        horizon={{
          kind: "irreversible_immediate",
          actionKind: "payment",
          serviceLabel: "外部邮箱",
          recipientOrTarget: "青禾花艺（order@example.com）",
          amountDisplay: "¥1,480.00",
          recurrence: "one_time",
          recurrenceLabel: "单次采购，无续费",
          taintedByExternalInput: true,
        }}
        sourceIcon={{ kind: "provider", label: "外部邮箱", iconNode: <Icon name="send" size="xs" /> }}
        question="发送「6 月花材补货单」给青禾花艺？"
        detailsLabel="查看邮件正文"
        detailsSlot="主题：6 月花材补货单（总计 ¥1,480.00，单次采购无续费）· 正文含 1 处外部报价网页摘录。"
        onApprove={() => setC4State("settled")}
        onReject={() => setC4State("rejected")}
      />
    </div>
  );
}
