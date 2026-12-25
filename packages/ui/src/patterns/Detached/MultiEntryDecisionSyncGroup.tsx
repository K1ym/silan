import type { HTMLAttributes, ReactNode, Ref } from "react";
import type { ApprovalDecisionState } from "../../ai/index.ts";
import { Badge, Icon, StatusDot } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import styles from "./Detached.module.css";

export interface SharedFiberDecisionView {
  readonly suspendedFiberId: string;
  readonly decisionState: ApprovalDecisionState;
  /** Projects C-1 409 already_settled: settled calmly by another entry/window without red error chrome. */
  readonly settledByOtherEntry?: boolean;
  /** Projects C-1 409 wake_rejected / stale_run_basis: stale card invalidated calmly. */
  readonly staleReasonLabel?: string;
}

export interface MultiEntryDecisionSyncGroupProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  decision: SharedFiberDecisionView;
  chatEntryLabel?: string;
  sidebarEntryLabel?: string;
  chatCardSlot: ReactNode;
  sidebarRowSlot?: ReactNode;
  liveBarSlot?: ReactNode;
  viewProgressLabel?: string;
  onViewLatestProgress?: () => void;
}

function statusPillCopy(state: ApprovalDecisionState, settledByOther?: boolean): string {
  if (state === "in_flight") return "同步锁定中";
  if (state === "settled") return settledByOther ? "已由另一处完成" : "已同步落盘";
  if (state === "stale") return "已失效清理";
  if (state === "rejected") return "已同步取消";
  return "共享待确认";
}

/**
 * Pattern 3B: Multi-entry single-decision synchronization container
 * (docs/design/patterns/detached-cross-device.md §1, C-1 R4_SINGLE_DECISION_PER_FIBER & R5_CONFLICT_409_ROUTING).
 * - Coordinates chat approval card, sidebar task row, and optional live bar around one controlled suspendedFiberId.
 * - Calmly converges concurrent 409 already_settled & stale states with zero red error panic.
 */
export function MultiEntryDecisionSyncGroup({
  ref,
  decision,
  chatEntryLabel = "对话内确认卡",
  sidebarEntryLabel = "侧栏同步任务项",
  chatCardSlot,
  sidebarRowSlot,
  liveBarSlot,
  viewProgressLabel = "查看进展",
  onViewLatestProgress,
  className,
  ...rest
}: MultiEntryDecisionSyncGroupProps) {
  const { decisionState, settledByOtherEntry, staleReasonLabel } = decision;
  const pillText = statusPillCopy(decisionState, settledByOtherEntry);
  const showConvergenceStrip =
    decisionState === "in_flight" ||
    (decisionState === "settled" && Boolean(settledByOtherEntry)) ||
    decisionState === "stale";

  return (
    <section
      ref={ref}
      aria-label={rest["aria-label"] ?? "多入口单一决定同步区"}
      data-multi-entry-sync=""
      data-fiber-id={decision.suspendedFiberId}
      data-decision-state={decisionState}
      data-settled-by-other={settledByOtherEntry ? "true" : undefined}
      className={cx(styles.syncRoot, className)}
      {...rest}
    >
      <div className={cx(styles.syncGrid, !sidebarRowSlot && styles.syncGridSingle)}>
        <div className={styles.entryBox} data-sync-entry="chat">
          <div className={styles.entryHead}>
            <span>{chatEntryLabel}</span>
            <Badge
              variant="plain"
              tone={
                decisionState === "in_flight"
                  ? "accent"
                  : decisionState === "settled"
                    ? "success"
                    : decisionState === "stale"
                      ? "warning"
                      : "neutral"
              }
            >
              {pillText}
            </Badge>
          </div>
          <div className={styles.entrySlot}>{chatCardSlot}</div>
        </div>

        {sidebarRowSlot ? (
          <div className={styles.entryBox} data-sync-entry="sidebar">
            <div className={styles.entryHead}>
              <span>{sidebarEntryLabel}</span>
              <span>同源联动</span>
            </div>
            <div className={styles.entrySlot}>{sidebarRowSlot}</div>
          </div>
        ) : null}
      </div>

      {liveBarSlot ? <div className={styles.liveBarSlotWrap}>{liveBarSlot}</div> : null}

      {showConvergenceStrip ? (
        <div
          role="status"
          aria-live="polite"
          data-sync-convergence={decisionState}
          className={styles.convergenceStrip}
        >
          <div className={styles.convergenceLeft}>
            {decisionState === "in_flight" ? (
              <>
                <StatusDot status="working" showLabel={false} />
                <span>正在提交你的决定，全部入口已即时锁死防止重复提交。</span>
              </>
            ) : decisionState === "settled" && settledByOtherEntry ? (
              <>
                <span className={styles.convergenceIconOk} aria-hidden="true">
                  <Icon name="check-circle" size="xs" />
                </span>
                <span>这项确认已在刚才完成，无需重复操作。</span>
              </>
            ) : (
              <>
                <span className={styles.convergenceIconWarn} aria-hidden="true">
                  <Icon name="alert-circle" size="xs" />
                </span>
                <span>{staleReasonLabel ?? "授权或上下文已更新，旧确认卡已失效，请查看最新状态。"}</span>
              </>
            )}
          </div>

          {decisionState === "settled" && settledByOtherEntry && onViewLatestProgress ? (
            <button
              type="button"
              className={styles.convergenceLink}
              onClick={onViewLatestProgress}
            >
              <span>{viewProgressLabel}</span>
              <Icon name="chevron-right" size="xs" />
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
