import type { HTMLAttributes, Ref } from "react";
import { Badge, Button, Icon } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import styles from "./CrossDevice.module.css";

export interface RelayTakeoverNoticeCardProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  /** Locked #P4 = A: non-blocking honest banner allowing offline note reading (blocking modal B retired). */
  presentation?: "banner";
  replacedByDeviceName: string;
  replacedAtLabel: string;
  /** Type-level honesty lock: auto-reconnect stops upon replaced state. */
  autoReconnectStopped: true;
  readOnlyActive?: boolean;
  keepReadOnlyLabel?: string;
  reclaimLabel?: string;
  onKeepReadOnly: () => void;
  onReclaimThisDevice: () => void;
}

/**
 * Pattern 4C: Dual-desktop `replaced` non-blocking honest takeover notice
 * (docs/design/patterns/detached-cross-device.md §2, locked #P4 = A, C-5 RelaySessionControlDraft).
 * - Non-blocking card allowing uninterrupted offline reading of local notes (blocking modal B retired).
 * - Clearly informs user that auto-reconnect has stopped and offers "保持只读查看" or "切换回本机接管".
 */
export function RelayTakeoverNoticeCard({
  ref,
  presentation = "banner",
  replacedByDeviceName,
  replacedAtLabel,
  autoReconnectStopped,
  readOnlyActive = false,
  keepReadOnlyLabel = "保持只读查看",
  reclaimLabel = "切换回本机接管",
  onKeepReadOnly,
  onReclaimThisDevice,
  className,
  ...rest
}: RelayTakeoverNoticeCardProps) {
  return (
    <article
      ref={ref}
      role="status"
      aria-live="polite"
      aria-label={rest["aria-label"] ?? `主工作连接已由${replacedByDeviceName}接管`}
      data-relay-takeover-card=""
      data-presentation={presentation}
      data-auto-reconnect-stopped={autoReconnectStopped ? "true" : "false"}
      data-read-only-active={readOnlyActive ? "true" : "false"}
      className={cx(styles.takeoverCard, readOnlyActive && styles.takeoverCardReadOnly, className)}
      {...rest}
    >
      {readOnlyActive ? (
        <>
          <Badge variant="plain" tone="neutral" size="md" leading={<Icon name="laptop" size="xs" />}>
            已保持本地只读查看 · 不会自动抢回连接
          </Badge>
          <p className={styles.takeoverDesc}>
            你仍可流畅阅读本机保存的全部笔记；需要重新作为主工作设备同步时，随时切换回本机接管。
          </p>
          <div className={styles.takeoverFoot}>
            <span className={styles.takeoverMeta}>主连接当前位于「{replacedByDeviceName}」</span>
            <div className={styles.actionRow}>
              <Button
                variant="primary"
                shape="pill"
                size="md"
                data-takeover-action="reclaim"
                onClick={onReclaimThisDevice}
              >
                {reclaimLabel}
              </Button>
            </div>
          </div>
        </>
      ) : (
        <>
          <Badge variant="plain" tone="warning" size="md" leading={<Icon name="laptop" size="xs" />}>
            连接已由另一台电脑接管 · 本机已停止自动重连
          </Badge>
          <h3 className={styles.takeoverTitle}>「{replacedByDeviceName}」刚才接管了你的主工作连接</h3>
          <p className={styles.takeoverDesc}>
            为避免两台电脑同时改写同一份笔记，本机已暂停同步且不自动抢回连接，你仍可阅读本地笔记。
          </p>
          <div className={styles.takeoverFoot}>
            <span className={styles.takeoverMeta}>接管时间 · {replacedAtLabel}</span>
            <div className={styles.actionRow}>
              <Button
                variant="secondary"
                shape="pill"
                size="md"
                data-takeover-action="readonly"
                onClick={onKeepReadOnly}
              >
                {keepReadOnlyLabel}
              </Button>
              <Button
                variant="primary"
                shape="pill"
                size="md"
                data-takeover-action="reclaim"
                onClick={onReclaimThisDevice}
              >
                {reclaimLabel}
              </Button>
            </div>
          </div>
        </>
      )}
    </article>
  );
}
