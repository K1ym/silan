import type { HTMLAttributes, ReactNode, Ref } from "react";
import { Badge, Button, Icon, type IconName } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import styles from "./Delegation.module.css";

export type FourControlKind = "stop" | "revoke" | "undo" | "forget";

export interface FourControlActionDescriptor {
  readonly kind: FourControlKind;
  readonly label: string;
  readonly timingBadge: string;
  /** Pure operational effect description (zero model runtime cost numbers). */
  readonly effectSummary: string;
  readonly boundaryNote: string;
  readonly footerMeta?: string;
  readonly triggerLabel?: string;
  readonly enabled: boolean;
  readonly disabledReason?: string;
  readonly triggerRef?: Ref<HTMLButtonElement>;
  readonly onTrigger: () => void;
}

export interface FourControlsBoundaryBarProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  actions: readonly FourControlActionDescriptor[];
  /** Optional honest feedback region rendered below the 2x2 boundary matrix. */
  feedbackSlot?: ReactNode;
}

const CONTROL_META: Readonly<
  Record<FourControlKind, { icon: IconName; solid?: boolean; defaultTrigger: string; defaultMeta: string }>
> = {
  stop: { icon: "square", solid: true, defaultTrigger: "停止任务", defaultMeta: "无需弹窗" },
  revoke: { icon: "shield-off", defaultTrigger: "收回权限", defaultMeta: "可再托付" },
  undo: { icon: "rotate-ccw", defaultTrigger: "撤回修改", defaultMeta: "按份核验" },
  forget: { icon: "trash-2", defaultTrigger: "打开确认框", defaultMeta: "安全焦锁取消" },
};

/**
 * Pattern 2C: Independent 2x2 semantic boundary matrix separating Stop, Revoke, Undo, and Forget
 * (docs/design/patterns/coauthor-delegation.md §2.3, JOURNEYS J4.3).
 * - Never conflates the 4 controls and never displays model runtime costs.
 * - Uses danger-ghost solely on Forget trigger while reserving solid danger red for the AlertDialog.
 */
export function FourControlsBoundaryBar({
  ref,
  actions,
  feedbackSlot,
  className,
  ...rest
}: FourControlsBoundaryBarProps) {
  return (
    <section
      ref={ref}
      aria-label={rest["aria-label"] ?? "四分控制独立语义边界"}
      data-four-controls-bar=""
      className={cx(styles.controlsRoot, className)}
      {...rest}
    >
      <div className={styles.controlsGrid}>
        {actions.map((action) => {
          const meta = CONTROL_META[action.kind];
          const isForget = action.kind === "forget";

          return (
            <article
              key={action.kind}
              data-control-kind={action.kind}
              className={styles.controlCard}
            >
              <div>
                <div className={styles.controlHead}>
                  <span className={cx(styles.controlName, isForget && styles.controlNameDanger)}>
                    <Icon name={meta.icon} size="xs" weight={meta.solid ? "solid" : "outline"} />
                    <span>{action.label}</span>
                  </span>
                  <Badge variant="outline" className={styles.tabular}>
                    {action.timingBadge}
                  </Badge>
                </div>

                <p className={styles.controlEffect}>{action.effectSummary}</p>
                <p className={styles.controlBoundary}>{action.boundaryNote}</p>
              </div>

              <div className={styles.controlFoot}>
                <span className={styles.controlMeta}>{action.footerMeta ?? meta.defaultMeta}</span>
                <Button
                  ref={action.triggerRef}
                  size="sm"
                  variant={isForget ? "danger-ghost" : "secondary"}
                  aria-disabled={!action.enabled ? "true" : undefined}
                  title={!action.enabled ? action.disabledReason : undefined}
                  data-control-trigger={action.kind}
                  onClick={action.enabled ? action.onTrigger : undefined}
                >
                  {action.triggerLabel ?? meta.defaultTrigger}
                </Button>
              </div>
            </article>
          );
        })}
      </div>

      {feedbackSlot ? (
        <div className={styles.feedbackWrap} role="status" aria-live="polite">
          {feedbackSlot}
        </div>
      ) : null}
    </section>
  );
}
