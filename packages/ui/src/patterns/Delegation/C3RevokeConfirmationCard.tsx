import type { HTMLAttributes, KeyboardEvent, ReactNode, Ref } from "react";
import { useEffect, useId, useRef, useState } from "react";
import type { ApprovalDecisionState } from "../../ai/index.ts";
import { Badge, Button, Icon } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import styles from "./Delegation.module.css";

export interface C3RevokeConfirmationCardProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  fiberId: string;
  decisionState: ApprovalDecisionState;
  /** Locked #P2 = A: neutral high-contrast primary confirm button (solid danger red reserved for Forget). */
  confirmButtonTone?: "primary";
  folderDisplayName: string;
  currentTermSummary: string;
  activeRunCount: number;
  savedFilesPreservedHint: string;
  question?: string;
  confirmLabel?: string;
  keepLabel?: string;
  detailsLabel?: string;
  collapseDetailsLabel?: string;
  settledSummary?: string;
  onConfirmRevoke: () => void;
  onKeepCurrent: () => void;
  scopeDetailsSlot?: ReactNode;
}

function defaultSettledCopy(
  state: ApprovalDecisionState,
  folderDisplayName: string,
  activeRunCount: number,
): string {
  if (state === "stale") return "这条撤权确认已处理或前提已变化，无需重复操作。";
  if (state === "rejected") return `已保持现状，「${folderDisplayName}」目录权限未变更。`;
  return activeRunCount > 0
    ? `已收回「${folderDisplayName}」目录权限，正在进行的 ${activeRunCount} 项整理已立即中止，已保存文件完好保留。`
    : `已收回「${folderDisplayName}」目录权限，后续写入将重新请你确认，已保存文件完好保留。`;
}

/**
 * Pattern 2B: Conversational natural-language C3 directory-grant revocation card
 * (docs/design/patterns/coauthor-delegation.md §2, locked #P2 = A, C-3 WorkspaceGrantRevokeProposal).
 * - Amber pure-text eyebrow + neutral high-contrast `primary` confirm button (retired danger-red B not implemented).
 * - 0ms anti-double-click guard locking width and retaining keyboard focus while in_flight.
 * - Explicitly distinguishes revoke (stops running work & blocks future writes) from deleting already saved files.
 */
export function C3RevokeConfirmationCard({
  ref,
  fiberId,
  decisionState,
  confirmButtonTone = "primary",
  folderDisplayName,
  currentTermSummary,
  activeRunCount,
  savedFilesPreservedHint,
  question,
  confirmLabel = "立即收回权限",
  keepLabel = "保持现状",
  detailsLabel = "查看目录范围",
  collapseDetailsLabel = "收起范围",
  settledSummary,
  onConfirmRevoke,
  onKeepCurrent,
  scopeDetailsSlot,
  className,
  onKeyDown,
  ...rest
}: C3RevokeConfirmationCardProps) {
  const detailsId = useId();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<"revoke" | "keep" | null>(null);
  const prevFiberIdRef = useRef(fiberId);

  useEffect(() => {
    if (prevFiberIdRef.current !== fiberId) {
      prevFiberIdRef.current = fiberId;
      setPendingAction(null);
      setDetailsOpen(false);
    }
  }, [fiberId]);

  useEffect(() => {
    if (decisionState !== "pending") {
      setPendingAction(null);
    }
  }, [decisionState]);

  const isLocked = decisionState !== "pending" || pendingAction !== null;
  const isInFlight = decisionState === "in_flight" || pendingAction !== null;

  const triggerAction = (kind: "revoke" | "keep", fn: () => void) => {
    if (isLocked) return;
    setPendingAction(kind);
    fn();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || isLocked) return;
    if (event.key === "Escape") {
      event.preventDefault();
      triggerAction("keep", onKeepCurrent);
    }
  };

  const resolvedQuestion = question ?? `收回 Silan 对「${folderDisplayName}」目录的持续整理权限？`;
  const stopClause =
    activeRunCount > 0
      ? `将立即中止正在进行的 ${activeRunCount} 项目录整理，后续写入需重新请你确认；`
      : "后续写入需重新请你确认；";

  return (
    <article
      ref={ref}
      aria-label={rest["aria-label"] ?? resolvedQuestion}
      data-c3-revoke-card=""
      data-fiber-id={fiberId}
      data-confirm-tone={confirmButtonTone}
      data-decision-state={isInFlight ? "in_flight" : decisionState}
      className={cx(styles.revokeCard, className)}
      onKeyDown={handleKeyDown}
      {...rest}
    >
      <div className={styles.revokeTopRow}>
        <Badge
          variant="plain"
          tone="warning"
          size="md"
          leading={<Icon name="shield-off" size="xs" />}
        >
          收回目录权限 · 立即中止在跑任务
        </Badge>
        <Badge variant="outline" className={styles.tabular}>
          {currentTermSummary}
        </Badge>
      </div>

      <h3 className={styles.revokeQuestion}>{resolvedQuestion}</h3>

      <p className={styles.revokeSub}>
        <span>
          {stopClause}
          {savedFilesPreservedHint}
        </span>
        {scopeDetailsSlot ? (
          <button
            type="button"
            aria-expanded={detailsOpen}
            aria-controls={detailsId}
            className={styles.detailToggleBtn}
            onClick={() => setDetailsOpen((prev) => !prev)}
          >
            {detailsOpen ? collapseDetailsLabel : detailsLabel}
          </button>
        ) : null}
      </p>

      {scopeDetailsSlot && detailsOpen ? (
        <div id={detailsId} data-revoke-details="" className={styles.detailFold}>
          {scopeDetailsSlot}
        </div>
      ) : null}

      {decisionState === "pending" || decisionState === "in_flight" ? (
        <div className={styles.revokeActions}>
          <span className={styles.folderChip}>
            <Icon name="folder" size="xs" />
            <span>{folderDisplayName}</span>
          </span>

          <div className={styles.revokeActionsRight}>
            <Button
              variant="secondary"
              shape="pill"
              size="md"
              shortcut="Esc"
              loading={pendingAction === "keep"}
              aria-disabled={isInFlight && pendingAction !== "keep" ? "true" : undefined}
              data-revoke-action="keep"
              onClick={() => triggerAction("keep", onKeepCurrent)}
            >
              {keepLabel}
            </Button>

            {/* Locked #P2 = A: neutral high-contrast primary button (solid red reserved for Forget) */}
            <Button
              variant="primary"
              shape="pill"
              size="md"
              loading={
                pendingAction === "revoke" ||
                (decisionState === "in_flight" && pendingAction === null)
              }
              aria-disabled={
                isInFlight &&
                pendingAction !== "revoke" &&
                !(decisionState === "in_flight" && pendingAction === null)
                  ? "true"
                  : undefined
              }
              data-revoke-action="confirm"
              onClick={() => triggerAction("revoke", onConfirmRevoke)}
            >
              {confirmLabel}
            </Button>
          </div>
        </div>
      ) : (
        <div className={styles.settledRow} data-revoke-settled="" role="status" aria-live="polite">
          <span
            className={
              decisionState === "settled"
                ? styles.iconOk
                : decisionState === "stale"
                  ? styles.iconWarn
                  : styles.iconMuted
            }
            aria-hidden="true"
          >
            <Icon
              name={
                decisionState === "settled"
                  ? "check"
                  : decisionState === "stale"
                    ? "alert-circle"
                    : "minus"
              }
              size="xs"
            />
          </span>
          <span>
            {settledSummary ?? defaultSettledCopy(decisionState, folderDisplayName, activeRunCount)}
          </span>
        </div>
      )}
    </article>
  );
}
