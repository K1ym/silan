import { useState } from "react";
import {
  ApprovalCard,
  type ApprovalDecisionState,
  type ApprovalTermOverridePreset,
  type ApprovalTimeHorizon,
} from "../../ai/index.ts";
import { Button } from "../../components/index.ts";
import {
  DelegationControlPattern,
  type DelegationLifecycleStage,
} from "./DelegationControlPattern.tsx";

const STAGE_META: Readonly<
  Record<
    DelegationLifecycleStage,
    {
      horizon: ApprovalTimeHorizon;
      proposedPreset: ApprovalTermOverridePreset;
      question: string;
      details: string;
      tierMeta: string;
    }
  >
> = {
  once_this_turn: {
    horizon: { kind: "once_this_turn", scopeLabel: "花店进货单", targetCount: 2 },
    proposedPreset: "once_this_turn",
    question: "允许本次修改「花店进货单」中的 2 份报价？",
    details: "范围：仅本次修改「花店进货单」内 2 份报价单 · 完成后自动失效，绝不静默升级长期权限。",
    tierMeta: "仅限本次",
  },
  finite: {
    horizon: { kind: "finite" },
    proposedPreset: "7d",
    question: "允许 Silan 直接整理「花店进货单」目录？",
    details: "范围：本地目录「花店进货单」读写与核价更新 · 不含对外发送或付款 · 到期自动恢复询问。",
    tierMeta: "有限期 · 7 天",
  },
  until_revoked: {
    horizon: { kind: "until_revoked" },
    proposedPreset: "until_revoked",
    question: "允许 Silan 持续整理「花店进货单」目录？",
    details: "范围：本地目录「花店进货单」持续整理与核价更新 · 不含对外发送或付款 · 可随时撤销。",
    tierMeta: "持续有效",
  },
};

export function SingleFocusDelegationEvolution() {
  const [stage, setStage] = useState<DelegationLifecycleStage>("finite");
  const [decisionState, setDecisionState] = useState<ApprovalDecisionState>("pending");
  const [selectedPreset, setSelectedPreset] = useState<ApprovalTermOverridePreset>("7d");

  const meta = STAGE_META[stage];

  const handleStageChange = (next: DelegationLifecycleStage) => {
    setStage(next);
    setSelectedPreset(STAGE_META[next].proposedPreset);
    setDecisionState("pending");
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {decisionState !== "pending" ? (
        <div>
          <Button size="sm" variant="secondary" onClick={() => setDecisionState("pending")}>
            复位当前确认卡
          </Button>
        </div>
      ) : null}

      <DelegationControlPattern
        activeStage={stage}
        onStageChange={handleStageChange}
        approvalCardSlot={
          <ApprovalCard
            fiberId={`fiber-delegation-${stage}`}
            decisionState={decisionState}
            horizon={meta.horizon}
            allowInPlaceTermOverride
            proposedPreset={meta.proposedPreset}
            selectedPreset={selectedPreset}
            referenceDateIso="2026-12-25"
            tierMetaLabel={meta.tierMeta}
            question={meta.question}
            detailsSlot={meta.details}
            onTermOverrideChange={(next) => setSelectedPreset(next)}
            onApprove={() => setDecisionState("settled")}
            onApproveOnceFallback={() => setDecisionState("settled")}
            onReject={() => setDecisionState("rejected")}
          />
        }
      />
    </div>
  );
}
