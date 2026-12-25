import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cx } from "../../foundation/index.ts";
import styles from "./HonestReceipt.module.css";

export interface PyramidReportEyebrowMeta {
  readonly label?: string;
  /** Objective elapsed time only — model runtime cost numbers are intentionally excluded. */
  readonly elapsedLabel?: string;
}

export interface PyramidReportEvidenceBullet {
  readonly id: string;
  readonly lead?: string;
  readonly text: string;
  readonly citationSlot?: ReactNode;
}

export interface PyramidReportPendingDecision {
  readonly label?: string;
  readonly prompt: string;
  readonly urgency?: "immediate_approval" | "when_convenient";
  readonly actionSlot?: ReactNode;
}

export interface PyramidReportProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  eyebrowMeta?: PyramidReportEyebrowMeta;
  /** Layer 1 lead conclusion (zero artificial 450-character truncation). */
  headline: ReactNode;
  /** Layer 1 direct artifact links slot (typically ArtifactRefCard variant="compact", #A4 = A). */
  artifactRefsSlot?: ReactNode;
  /** Layer 2 supporting evidence bullets scaling naturally with task complexity. */
  evidenceBullets: readonly PyramidReportEvidenceBullet[];
  /** Layer 3 optional single pending decision; omitted with zero DOM when null/undefined. */
  pendingDecision?: PyramidReportPendingDecision | null;
}

/**
 * Three-layer pyramid off-page completion report (receipts-approval-live.md §1.3, C-2 PyramidSummary).
 * - Zero artificial 450-character truncation cap.
 * - Zero model runtime cost numbers (only objective elapsed duration in eyebrow).
 */
export function PyramidReport({
  ref,
  eyebrowMeta,
  headline,
  artifactRefsSlot,
  evidenceBullets,
  pendingDecision,
  className,
  ...rest
}: PyramidReportProps) {
  const eyebrowLabel = eyebrowMeta?.label ?? "离页完成汇报";

  return (
    <section
      ref={ref}
      aria-label={rest["aria-label"] ?? eyebrowLabel}
      data-pyramid-report=""
      className={cx(styles.pyramid, className)}
      {...rest}
    >
      <div className={styles.pyrEyebrow}>
        <span>{eyebrowLabel}</span>
        {eyebrowMeta?.elapsedLabel ? (
          <span className={styles.pyrElapsed}>{eyebrowMeta.elapsedLabel}</span>
        ) : null}
      </div>

      <p data-pyramid-layer="headline" className={styles.pyrHeadline}>
        {headline}
      </p>

      {artifactRefsSlot ? (
        <div data-pyramid-layer="artifacts" className={styles.pyrArtifacts}>
          {artifactRefsSlot}
        </div>
      ) : null}

      {evidenceBullets.length > 0 ? (
        <ul data-pyramid-layer="evidence" className={styles.pyrBullets}>
          {evidenceBullets.map((bullet) => (
            <li key={bullet.id} className={styles.pyrBullet}>
              {bullet.lead ? <span className={styles.pyrBulletLead}>{bullet.lead}：</span> : null}
              <span>{bullet.text}</span>
              {bullet.citationSlot ? <span className={styles.pyrBulletCite}>{bullet.citationSlot}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}

      {pendingDecision ? (
        <div
          data-pyramid-layer="pending-decision"
          data-urgency={pendingDecision.urgency ?? "when_convenient"}
          className={styles.pyrPending}
        >
          <div className={styles.pyrPendingHead}>
            <span
              className={cx(
                styles.pyrPendingLabel,
                pendingDecision.urgency === "immediate_approval" && styles.pyrPendingUrgent,
              )}
            >
              {pendingDecision.label ?? "待决定项（1）"}
            </span>
          </div>
          <p className={styles.pyrPendingPrompt}>{pendingDecision.prompt}</p>
          {pendingDecision.actionSlot ? (
            <div className={styles.pyrPendingActions}>{pendingDecision.actionSlot}</div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
