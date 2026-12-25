import type { HTMLAttributes, ReactNode, Ref } from "react";
import { SegmentedControl } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import styles from "./Delegation.module.css";

export type DelegationLifecycleStage = "once_this_turn" | "finite" | "until_revoked";

export interface DelegationControlPatternProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  activeStage: DelegationLifecycleStage;
  onStageChange?: (stage: DelegationLifecycleStage) => void;
  stageLabels?: Readonly<Partial<Record<DelegationLifecycleStage, string>>>;
  stageNote?: string;
  /** Composes ai/ApprovalCard so the single active confirm button always holds Cerulean focus. */
  approvalCardSlot: ReactNode;
  /** Optional supplementary slot (e.g. C3RevokeConfirmationCard or boundary guidance). */
  supplementarySlot?: ReactNode;
}

const DEFAULT_STAGE_LABELS: Readonly<Record<DelegationLifecycleStage, string>> = {
  once_this_turn: "仅限本次",
  finite: "有限期托付",
  until_revoked: "持续直到撤销",
};

const STAGE_ORDER: readonly DelegationLifecycleStage[] = [
  "once_this_turn",
  "finite",
  "until_revoked",
];

/**
 * Pattern 2A: Single-focus delegation lifecycle evolution container
 * (docs/design/patterns/coauthor-delegation.md §2, C-3 WorkspaceGrantProposal).
 * - Switches cleanly between once / finite (prioritized) / until_revoked in natural Chinese.
 * - Keeps exactly one active ApprovalCard in focus with single Cerulean primary accent and zero model runtime cost.
 */
export function DelegationControlPattern({
  ref,
  activeStage,
  onStageChange,
  stageLabels,
  stageNote = "未托付目录默认仅限本次；重复单次同意绝不静默升级长期权限",
  approvalCardSlot,
  supplementarySlot,
  className,
  ...rest
}: DelegationControlPatternProps) {
  return (
    <section
      ref={ref}
      aria-label={rest["aria-label"] ?? "托付生命周期单焦点演进"}
      data-delegation-control=""
      data-active-stage={activeStage}
      className={cx(styles.delegationRoot, className)}
      {...rest}
    >
      <div className={styles.stageBar}>
        <SegmentedControl
          variant="floating"
          size="sm"
          aria-label="切换托付有效期阶段"
          value={activeStage}
          onValueChange={(next) => onStageChange?.(next as DelegationLifecycleStage)}
        >
          {STAGE_ORDER.map((stage) => (
            <SegmentedControl.Item key={stage} value={stage}>
              {stageLabels?.[stage] ?? DEFAULT_STAGE_LABELS[stage]}
            </SegmentedControl.Item>
          ))}
        </SegmentedControl>

        {stageNote ? <span className={styles.stageNote}>{stageNote}</span> : null}
      </div>

      <div className={styles.cardSlotWrap}>{approvalCardSlot}</div>

      {supplementarySlot ? <div className={styles.cardSlotWrap}>{supplementarySlot}</div> : null}
    </section>
  );
}
