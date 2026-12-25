import type { HTMLAttributes, ReactNode, Ref } from "react";
import { Button, Icon, type IconName } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import { AiSourceIcon, type AiSourceIconSpec } from "../SourceIcon/AiSourceIcon.tsx";
import styles from "./HonestReceipt.module.css";

export type HonestReceiptKind = "partial" | "rejected" | "outcome_unknown" | "interrupted";

export interface HonestReceiptArtifactAction {
  readonly label: string;
  readonly onOpen: () => void;
}

export interface HonestReceiptRecoveryAction {
  readonly id: string;
  readonly label: string;
  readonly variant?: "secondary" | "ghost" | "primary";
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  /** Marks a replay action so replayForbidden=true forcibly locks it. */
  readonly isReplay?: boolean;
  readonly onSelect: () => void;
}

export interface HonestReceiptProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  receiptKind: HonestReceiptKind;
  /** Row 1: committed fact already persisted (projects C-2 TwoLineReceipt.actionLine). */
  committedLine: string;
  committedSourceIcon?: AiSourceIconSpec | null;
  /** Row 2: remaining / rejected / unknown / interrupted fact (projects C-2 TwoLineReceipt.remainingLine). */
  remainingLine: string;
  remainingSourceIcon?: AiSourceIconSpec | null;
  /**
   * Projects C-2 DetachedRunStatusView.replayForbidden.
   * When true, strictly locks replay with aria-disabled="true" and never fires blind replay.
   */
  replayForbidden: boolean;
  replayForbiddenLabel?: string;
  replayForbiddenReason?: string;
  statusTag?: string;
  artifactAction?: HonestReceiptArtifactAction;
  recoveryActions?: readonly HonestReceiptRecoveryAction[];
  pendingSuspensionSlot?: ReactNode;
}

const SECOND_ROW_META: Readonly<Record<HonestReceiptKind, { icon: IconName; toneClass: string }>> = {
  partial: { icon: "alert-circle", toneClass: styles.toneDanger },
  rejected: { icon: "minus", toneClass: styles.toneMuted },
  outcome_unknown: { icon: "alert-triangle", toneClass: styles.toneWarning },
  interrupted: { icon: "alert-circle", toneClass: styles.toneWarning },
};

/**
 * Two-line honest receipt (receipts-approval-live.md §1.2, C-2 TwoLineReceipt).
 * Permanently separates committed truth (Row 1) from remaining/rejected/unknown/interrupted
 * truth (Row 2), and enforces an aria-disabled replay lock whenever replayForbidden === true.
 */
export function HonestReceipt({
  ref,
  receiptKind,
  committedLine,
  committedSourceIcon,
  remainingLine,
  remainingSourceIcon,
  replayForbidden,
  replayForbiddenLabel = "重放已禁用",
  replayForbiddenReason,
  statusTag,
  artifactAction,
  recoveryActions = [],
  pendingSuspensionSlot,
  className,
  ...rest
}: HonestReceiptProps) {
  const secondMeta = SECOND_ROW_META[receiptKind];
  const hasExplicitReplayAction = recoveryActions.some((act) => act.isReplay);
  const showDefaultReplayLock = replayForbidden && !hasExplicitReplayAction;
  const showActionRow = showDefaultReplayLock || recoveryActions.length > 0;

  return (
    <section
      ref={ref}
      aria-label={rest["aria-label"] ?? "两行诚实执行回执"}
      data-honest-receipt=""
      data-receipt-kind={receiptKind}
      data-replay-forbidden={replayForbidden ? "true" : "false"}
      className={cx(styles.receipt, className)}
      {...rest}
    >
      {/* Row 1: Committed truth (physically separate) */}
      <div data-receipt-row="committed" className={styles.receiptLine}>
        <span className={cx(styles.recIcon, styles.toneSuccess)} aria-hidden="true">
          <Icon name="check" size="xs" />
        </span>
        <div className={styles.recBody}>
          <AiSourceIcon spec={committedSourceIcon} size={16} className={styles.recInlineSrc} />
          <span>{committedLine}</span>
          {artifactAction ? (
            <button type="button" className={styles.recLink} onClick={artifactAction.onOpen}>
              {artifactAction.label}
            </button>
          ) : null}
        </div>
        {statusTag ? <span className={styles.recTag}>{statusTag}</span> : null}
      </div>

      {/* Row 2: Remaining / rejected / unknown / interrupted truth (physically separate hairline row) */}
      <div data-receipt-row="remaining" className={cx(styles.receiptLine, styles.receiptSecond)}>
        <span className={cx(styles.recIcon, secondMeta.toneClass)} aria-hidden="true">
          <Icon name={secondMeta.icon} size="xs" />
        </span>
        <div className={styles.recBody}>
          <AiSourceIcon spec={remainingSourceIcon} size={16} className={styles.recInlineSrc} />
          <span>{remainingLine}</span>
        </div>
      </div>

      {showActionRow ? (
        <div className={styles.recActions}>
          {showDefaultReplayLock ? (
            <Button
              size="sm"
              variant="secondary"
              aria-disabled="true"
              data-replay-lock="true"
              title={replayForbiddenReason ?? "结果尚未确认，禁止盲目重放"}
              leading={<Icon name="lock" size="xs" />}
              className={styles.recLockedBtn}
            >
              {replayForbiddenLabel}
            </Button>
          ) : null}

          {recoveryActions.map((act) => {
            const lockedByReplay = replayForbidden && Boolean(act.isReplay);
            const isLocked = lockedByReplay || Boolean(act.disabled);
            return (
              <Button
                key={act.id}
                size="sm"
                variant={act.variant ?? "secondary"}
                aria-disabled={isLocked ? "true" : undefined}
                data-replay-lock={lockedByReplay ? "true" : undefined}
                title={lockedByReplay ? (act.disabledReason ?? replayForbiddenReason ?? "禁止盲目重放") : act.disabledReason}
                leading={lockedByReplay ? <Icon name="lock" size="xs" /> : undefined}
                className={lockedByReplay ? styles.recLockedBtn : undefined}
                onClick={isLocked ? undefined : act.onSelect}
              >
                {lockedByReplay ? replayForbiddenLabel : act.label}
              </Button>
            );
          })}
        </div>
      ) : null}

      {replayForbidden && replayForbiddenReason ? (
        <div className={styles.recHint}>{replayForbiddenReason}</div>
      ) : null}

      {pendingSuspensionSlot ? <div className={styles.pendingSlot}>{pendingSuspensionSlot}</div> : null}
    </section>
  );
}
