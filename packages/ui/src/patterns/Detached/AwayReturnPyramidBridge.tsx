import type { HTMLAttributes, ReactNode, Ref } from "react";
import {
  ArtifactRefCard,
  PyramidReport,
  type AiSourceIconSpec,
  type ArtifactRefKind,
  type PyramidReportEvidenceBullet,
  type PyramidReportEyebrowMeta,
  type PyramidReportPendingDecision,
} from "../../ai/index.ts";
import { Button, StatusDot } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import styles from "./Detached.module.css";

export interface AwayReturnPyramidBridgeArtifact {
  readonly kind: ArtifactRefKind;
  readonly id: string;
  readonly title: string;
  readonly metaLabel: string;
  /** Optional data-driven source icon; silently hidden with zero empty box when absent/failed. */
  readonly sourceIcon?: AiSourceIconSpec | null;
}

export interface AwayReturnPyramidBridgeProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  eyebrowMeta?: PyramidReportEyebrowMeta;
  /** Lead conclusion scaling naturally with task complexity (zero 450-char hard cap). */
  headline: ReactNode;
  evidenceBullets: readonly PyramidReportEvidenceBullet[];
  artifacts: readonly AwayReturnPyramidBridgeArtifact[];
  artifactOpenLabel?: string;
  onOpenArtifact: (artifactId: string) => void;
  pendingDecision?: PyramidReportPendingDecision | null;
  /** Projects C-2 OutboxDeliveryDisposition="immediate_approval" (0ms bypass of 60s coalescing). */
  immediateApprovalBypass?: boolean;
  immediateApprovalTitle?: string;
  immediateApprovalPrompt?: string;
  immediateApprovalActionLabel?: string;
  onJumpImmediateApproval?: () => void;
}

/**
 * Pattern 3D: Away-return three-layer pyramid report bridged directly to live artifacts
 * (docs/design/patterns/detached-cross-device.md §1, C-2 PyramidSummary + Outbox immediate_approval).
 * - Zero artificial 450-character truncation cap and zero model runtime cost display.
 * - Composes ai/PyramidReport + compact ArtifactRefCard (silent-hide sourceIcon).
 */
export function AwayReturnPyramidBridge({
  ref,
  eyebrowMeta,
  headline,
  evidenceBullets,
  artifacts,
  artifactOpenLabel = "打开原件",
  onOpenArtifact,
  pendingDecision,
  immediateApprovalBypass = false,
  immediateApprovalTitle = "1 项待确认已直通呈现（豁免合批等待）",
  immediateApprovalPrompt,
  immediateApprovalActionLabel = "去确认",
  onJumpImmediateApproval,
  className,
  ...rest
}: AwayReturnPyramidBridgeProps) {
  return (
    <section
      ref={ref}
      aria-label={rest["aria-label"] ?? (eyebrowMeta?.label ?? "离页回归汇报与原件桥接")}
      data-away-return-bridge=""
      data-immediate-approval={immediateApprovalBypass ? "true" : "false"}
      className={cx(styles.awayRoot, className)}
      {...rest}
    >
      {immediateApprovalBypass ? (
        <div role="status" aria-live="polite" data-immediate-approval-bar="" className={styles.urgentBypassBar}>
          <div className={styles.urgentBypassLeft}>
            <StatusDot status="waiting" showLabel={false} />
            <div>
              <div className={styles.urgentBypassTitle}>{immediateApprovalTitle}</div>
              {immediateApprovalPrompt ? (
                <div className={styles.urgentBypassDesc}>{immediateApprovalPrompt}</div>
              ) : null}
            </div>
          </div>

          {onJumpImmediateApproval ? (
            <Button
              size="sm"
              variant="accent"
              shape="pill"
              onClick={onJumpImmediateApproval}
            >
              {immediateApprovalActionLabel}
            </Button>
          ) : null}
        </div>
      ) : null}

      <PyramidReport
        eyebrowMeta={eyebrowMeta}
        headline={headline}
        evidenceBullets={evidenceBullets}
        pendingDecision={pendingDecision}
        artifactRefsSlot={
          artifacts.length > 0 ? (
            <div className={styles.artifactStack}>
              {artifacts.map((art) => (
                <ArtifactRefCard
                  key={art.id}
                  variant="compact"
                  kind={art.kind}
                  title={art.title}
                  metaLabel={art.metaLabel}
                  sourceIcon={art.sourceIcon}
                  openLabel={artifactOpenLabel}
                  onOpen={() => onOpenArtifact(art.id)}
                />
              ))}
            </div>
          ) : undefined
        }
      />
    </section>
  );
}
