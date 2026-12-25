import type { HTMLAttributes, Ref } from "react";
import { Button, Icon, StatusDot } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import styles from "./Detached.module.css";

export type ObserverConnectionState = "reconnecting" | "offline" | "restored";

export interface ObserverDetachedBannerProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  connectionState: ObserverConnectionState;
  /** Type-level honesty lock: observer disconnect NEVER claims background execution stopped. */
  backgroundStillRunning: true;
  title?: string;
  description?: string;
  retryLabel?: string;
  /** Reconnects observation stream only; intentionally exposes ZERO stop callback. */
  onRetryConnect: () => void;
}

const DEFAULT_COPY: Readonly<
  Record<ObserverConnectionState, { title: string; description: string; statusLabel: string }>
> = {
  reconnecting: {
    title: "暂时断开连接 · 后台整理仍在继续",
    description: "切页、刷新或网络波动不会中止本机任务，恢复连接后自动接回进展。",
    statusLabel: "重连中",
  },
  offline: {
    title: "当前网络离线 · 本机后台整理仍在继续",
    description: "本机正在继续推进既有步骤；联网后将自动接回最新进展，不会重复执行。",
    statusLabel: "等待联网",
  },
  restored: {
    title: "已恢复连接 · 已自动接回最新进展",
    description: "断连期间本机任务持续推进，未丢失任何步骤或已保存草稿。",
    statusLabel: "已接回",
  },
};

/**
 * Pattern 3A: Honest observer-detached reconnection banner
 * (docs/design/patterns/detached-cross-device.md §1, C-1 R6_DISCONNECT_DETACH_ONLY).
 * - Calm subtle surface, zero red panic box, zero spinner, zero "stopped" misstatement.
 * - Intentionally omits any stop callback so disconnect can never conflate with stopping work.
 */
export function ObserverDetachedBanner({
  ref,
  connectionState,
  backgroundStillRunning,
  title,
  description,
  retryLabel = "立即重连",
  onRetryConnect,
  className,
  ...rest
}: ObserverDetachedBannerProps) {
  const defaults = DEFAULT_COPY[connectionState];
  const isRestored = connectionState === "restored";

  return (
    <section
      ref={ref}
      role="status"
      aria-live="polite"
      aria-label={rest["aria-label"] ?? (title ?? defaults.title)}
      data-observer-detached-banner=""
      data-connection-state={connectionState}
      data-background-running={backgroundStillRunning ? "true" : "false"}
      className={cx(styles.detachBanner, className)}
      {...rest}
    >
      <div className={styles.detachLeft}>
        <span
          className={isRestored ? styles.detachIconOk : styles.detachIconWarn}
          aria-hidden="true"
        >
          <Icon name={isRestored ? "check-circle" : "wifi-off"} size="sm" />
        </span>
        <div className={styles.detachCopy}>
          <div className={styles.detachTitle}>{title ?? defaults.title}</div>
          <div className={styles.detachDesc}>{description ?? defaults.description}</div>
        </div>
      </div>

      {!isRestored ? (
        <div className={styles.detachActions}>
          <StatusDot
            tone="accent"
            pulse={connectionState === "reconnecting"}
            label={defaults.statusLabel}
          />
          <Button
            size="sm"
            variant="secondary"
            data-observer-retry=""
            onClick={onRetryConnect}
          >
            {retryLabel}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
