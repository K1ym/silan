import type { HTMLAttributes, Ref } from "react";
import { Button, Icon, StatusDot, type IconName, type LiveExecutionStatus } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import styles from "./CrossDevice.module.css";

export type PersonalDeviceKind = "laptop" | "desktop" | "phone" | "tablet";

export interface RemoteExecutionAttributionBarProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  executorDeviceName: string;
  executorDeviceKind: PersonalDeviceKind;
  runStatus: LiveExecutionStatus;
  taskSummary: string;
  /** Objective elapsed time (tabular-nums); model runtime cost is intentionally hidden. */
  elapsedLabel?: string;
  /** Plain-language data residency note (zero IP/port/WSS/lease jargon). */
  dataLocalityNote: string;
  stopped?: boolean;
  stopLabel?: string;
  inspectLabel?: string;
  onStopRemote?: () => void;
  onInspectProgress?: () => void;
}

const DEVICE_ICON: Readonly<Record<PersonalDeviceKind, IconName>> = {
  laptop: "laptop",
  desktop: "monitor",
  phone: "smartphone",
  tablet: "tablet",
};

function resolveHeadline(deviceName: string, status: LiveExecutionStatus, stopped: boolean): string {
  if (stopped) return `已停止「${deviceName}」上的当前处理`;
  if (status === "done") return `已在「${deviceName}」上完成处理`;
  if (status === "error") return `「${deviceName}」上的处理未全部完成`;
  if (status === "waiting") return `正在「${deviceName}」上等待你的确认`;
  return `正在「${deviceName}」上处理`;
}

/**
 * Pattern 4A: Apple Tahoe Handoff-inspired remote execution attribution bar
 * (docs/design/patterns/detached-cross-device.md §2, C-5 / JOURNEYS J4).
 * - Plain personal-user language: names the user's device & data locality with zero ops jargon or runtime cost.
 * - Pure solid Level 1 elevated surface (zero backdrop-filter blur).
 */
export function RemoteExecutionAttributionBar({
  ref,
  executorDeviceName,
  executorDeviceKind,
  runStatus,
  taskSummary,
  elapsedLabel,
  dataLocalityNote,
  stopped = false,
  stopLabel = "停止任务",
  inspectLabel = "查看进展",
  onStopRemote,
  onInspectProgress,
  className,
  ...rest
}: RemoteExecutionAttributionBarProps) {
  const headline = resolveHeadline(executorDeviceName, runStatus, stopped);
  const canStop = !stopped && (runStatus === "thinking" || runStatus === "working" || runStatus === "waiting");

  return (
    <article
      ref={ref}
      aria-label={rest["aria-label"] ?? headline}
      data-remote-attribution-bar=""
      data-device-kind={executorDeviceKind}
      data-run-status={stopped ? "stopped" : runStatus}
      className={cx(styles.handoffCard, className)}
      {...rest}
    >
      <div className={styles.handoffTop}>
        <div className={styles.deviceChip}>
          <span className={styles.deviceChipIcon} aria-hidden="true">
            <Icon name={DEVICE_ICON[executorDeviceKind]} size="sm" />
          </span>
          <span>{headline}</span>
        </div>

        <div className={styles.handoffMeta}>
          {stopped ? (
            <StatusDot tone="neutral" pulse={false} label="已停止" />
          ) : (
            <StatusDot status={runStatus} />
          )}
          {elapsedLabel ? <span className={styles.elapsed}>{elapsedLabel}</span> : null}
        </div>
      </div>

      <p className={styles.handoffBody}>{taskSummary}</p>

      <div className={styles.handoffFoot}>
        <span className={styles.localityNote}>
          <Icon name="lock" size="xs" />
          <span>{dataLocalityNote}</span>
        </span>

        {onStopRemote || onInspectProgress ? (
          <div className={styles.actionRow}>
            {canStop && onStopRemote ? (
              <Button size="sm" variant="ghost" data-remote-action="stop" onClick={onStopRemote}>
                {stopLabel}
              </Button>
            ) : null}
            {onInspectProgress ? (
              <Button size="sm" variant="secondary" data-remote-action="inspect" onClick={onInspectProgress}>
                {inspectLabel}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}
