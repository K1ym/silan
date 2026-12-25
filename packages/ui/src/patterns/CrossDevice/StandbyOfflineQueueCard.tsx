import type { HTMLAttributes, ReactNode, Ref } from "react";
import { Badge, Button, Icon } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import styles from "./CrossDevice.module.css";

export interface StandbyQueuedItem {
  readonly id: string;
  readonly summary: string;
  readonly queuedAtLabel: string;
  readonly canCancel: boolean;
}

export interface StandbyOfflineQueueCardProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  targetDeviceName: string;
  queuedItems: readonly StandbyQueuedItem[];
  statusBadgeLabel?: string;
  description?: string;
  emptyLabel?: string;
  cancelItemLabel?: string;
  footerActionsSlot?: ReactNode;
  onCancelQueuedItem: (itemId: string) => void;
}

/**
 * Pattern 4B: Honest lid-closed / offline encrypted standby queue card
 * (docs/design/patterns/detached-cross-device.md §2, C-5 STANDBY_MESSAGE).
 * - Explicitly declares "尚未开始执行" while the target device is asleep/offline; never pretends work is running.
 * - Zero ops/protocol jargon (no WSS/StandbyRelay/cipher names in user copy).
 */
export function StandbyOfflineQueueCard({
  ref,
  targetDeviceName,
  queuedItems,
  statusBadgeLabel = "尚未开始执行",
  description,
  emptyLabel = "当前没有离线暂存的请求。",
  cancelItemLabel = "取消暂存",
  footerActionsSlot,
  onCancelQueuedItem,
  className,
  ...rest
}: StandbyOfflineQueueCardProps) {
  const defaultDesc = `你的请求已加密暂存；等${targetDeviceName}唤醒上线后会自动接手，在此之前不会执行任何操作。`;

  return (
    <article
      ref={ref}
      aria-label={rest["aria-label"] ?? `${targetDeviceName}离线暂存队列`}
      data-standby-queue-card=""
      data-queued-count={queuedItems.length}
      className={cx(styles.standbyCard, className)}
      {...rest}
    >
      <div className={styles.handoffTop}>
        <Badge variant="plain" tone="warning" size="md" leading={<Icon name="moon" size="xs" />}>
          {targetDeviceName}当前已合盖或离线
        </Badge>
        <Badge variant="outline">{statusBadgeLabel}</Badge>
      </div>

      <p className={styles.handoffBody}>{description ?? defaultDesc}</p>

      {queuedItems.length > 0 ? (
        <div role="list" aria-label="离线暂存请求清单" className={styles.queueList}>
          {queuedItems.map((item) => (
            <div key={item.id} role="listitem" data-standby-item={item.id} className={styles.queueItem}>
              <div className={styles.queueItemLeft}>
                <span className={styles.queueItemIcon} aria-hidden="true">
                  <Icon name="clock" size="xs" />
                </span>
                <span className={styles.queueItemText}>{item.summary}</span>
                <span className={styles.queueItemTime}>{item.queuedAtLabel}</span>
              </div>

              {item.canCancel ? (
                <Button
                  size="sm"
                  variant="ghost"
                  data-cancel-standby={item.id}
                  onClick={() => onCancelQueuedItem(item.id)}
                >
                  {cancelItemLabel}
                </Button>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <p className={styles.queueEmpty}>{emptyLabel}</p>
      )}

      {footerActionsSlot ? <div className={styles.standbyFoot}>{footerActionsSlot}</div> : null}
    </article>
  );
}
