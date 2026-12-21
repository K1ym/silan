import { ApprovalCard as UiApprovalCard } from "@silan/ui/ai";
import type { DaemonEffectSummary } from "@/api/silanTypes";
import { describeEffectState, summarizeEffectAction } from "@/lib/effectCopy";

export type ApprovalCardProps = {
  effect: DaemonEffectSummary;
  spaceName?: string | null;
  busy?: boolean;
  compact?: boolean;
  onAuthorize?: (effectId: string) => void;
  onCancel?: (effectId: string) => void;
  onSnooze?: (effectId: string) => void;
};

/** Thin domain adapter mapping `DaemonEffectSummary` -> pure `@silan/ui/ai` `ApprovalCard`. */
export function ApprovalCard({ effect, ...rest }: ApprovalCardProps) {
  const status = describeEffectState(effect.state);
  const summary = summarizeEffectAction(effect);
  return (
    <UiApprovalCard
      item={{
        id: effect.effectId,
        statusLabel: status.label,
        statusTone: status.tone,
        actionable: status.actionable,
        inProgress: effect.state === "Authorized",
        title: summary.title,
        subtitle: summary.subtitle,
        target: summary.target,
        outcomeDetail: effect.outcomeDetail,
      }}
      {...rest}
    />
  );
}
