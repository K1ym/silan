import type { HTMLAttributes, ReactNode, Ref } from "react";
import { Button, Icon, type ButtonVariant, type IconName } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import styles from "./TakeoverBanner.module.css";

export type TakeoverBannerMode = "manual_edit_unread" | "revision_conflict" | "interrupted_restart";

export interface TakeoverBannerAction {
  readonly label: string;
  readonly variant?: ButtonVariant;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly onClick: () => void;
}

export interface TakeoverBannerProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  mode: TakeoverBannerMode;
  title: string;
  description: string;
  primaryAction: TakeoverBannerAction;
  secondaryAction?: TakeoverBannerAction;
  /** Optional dual-version comparison slot for 409 revision_conflict (zero silent overwrite). */
  compareSlot?: ReactNode;
}

const MODE_META: Readonly<
  Record<
    TakeoverBannerMode,
    { icon: IconName; iconClass: string; defaultPrimaryVariant: ButtonVariant; ariaLabel: string }
  >
> = {
  manual_edit_unread: {
    icon: "pencil",
    iconClass: styles.iconMuted,
    defaultPrimaryVariant: "primary",
    ariaLabel: "手改尚未重读提示",
  },
  revision_conflict: {
    icon: "layers",
    iconClass: styles.iconWarning,
    defaultPrimaryVariant: "secondary",
    ariaLabel: "双版本冲突保留提示",
  },
  interrupted_restart: {
    icon: "alert-circle",
    iconClass: styles.iconWarning,
    defaultPrimaryVariant: "primary",
    ariaLabel: "重启中断断点提示",
  },
};

/**
 * Three-state honest takeover banner (receipts-approval-live.md §4.2, JOURNEYS J1/J2).
 * - manual_edit_unread: never pretends the agent re-read user manual edits.
 * - revision_conflict (409): preserves both versions cleanly without silent overwrite.
 * - interrupted_restart: paused at checkpoint after restart, never auto-resumes.
 */
export function TakeoverBanner({
  ref,
  mode,
  title,
  description,
  primaryAction,
  secondaryAction,
  compareSlot,
  className,
  ...rest
}: TakeoverBannerProps) {
  const meta = MODE_META[mode];

  return (
    <section
      ref={ref}
      role="status"
      aria-label={rest["aria-label"] ?? meta.ariaLabel}
      data-takeover-banner=""
      data-mode={mode}
      className={cx(styles.banner, className)}
      {...rest}
    >
      <div className={styles.row}>
        <div className={styles.left}>
          <span className={cx(styles.iconWrap, meta.iconClass)} aria-hidden="true">
            <Icon name={meta.icon} size="sm" />
          </span>
          <div className={styles.copy}>
            <div className={styles.title}>{title}</div>
            <div className={styles.description}>{description}</div>
          </div>
        </div>

        <div className={styles.actions}>
          {secondaryAction ? (
            <Button
              size="sm"
              variant={secondaryAction.variant ?? "ghost"}
              disabled={secondaryAction.disabled}
              loading={secondaryAction.loading}
              onClick={secondaryAction.onClick}
            >
              {secondaryAction.label}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant={primaryAction.variant ?? meta.defaultPrimaryVariant}
            disabled={primaryAction.disabled}
            loading={primaryAction.loading}
            onClick={primaryAction.onClick}
          >
            {primaryAction.label}
          </Button>
        </div>
      </div>

      {compareSlot ? <div className={styles.compareWrap}>{compareSlot}</div> : null}
    </section>
  );
}
