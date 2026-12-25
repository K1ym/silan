import type { HTMLAttributes, Ref } from "react";
import { useRef, useState } from "react";
import { AlertDialog, Badge, Button, Icon, type IconName } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import styles from "./CrossDevice.module.css";
import type { PersonalDeviceKind } from "./RemoteExecutionAttributionBar.tsx";

export interface AuthorizedDeviceItem {
  readonly deviceId: string;
  readonly name: string;
  readonly kind: PersonalDeviceKind;
  readonly isCurrentDevice: boolean;
  readonly presence: "online" | "busy" | "offline";
  /** Plain Chinese status summary — zero IP, port, WSS, or token jargon. */
  readonly statusDetail: string;
  readonly revoking?: boolean;
}

export interface RevokedDeviceReceipt {
  readonly deviceName: string;
  readonly stoppedRunningWork: boolean;
  readonly localCopyDisclaimer: string;
}

export interface AuthorizedDeviceListPanelProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  /** Locked #P4 = A: single-step lightweight AlertDialog locking initial focus on Cancel. */
  revokeConfirmationMode?: "light_confirm";
  devices: readonly AuthorizedDeviceItem[];
  headerTitle?: string;
  privacyCaption?: string;
  currentDeviceBadgeLabel?: string;
  currentDeviceStatusLabel?: string;
  revokeActionLabel?: string;
  recentlyRevokedReceipt?: RevokedDeviceReceipt | null;
  onRequestRevokeDevice: (deviceId: string) => void;
}

const DEVICE_ICON: Readonly<Record<PersonalDeviceKind, IconName>> = {
  laptop: "laptop",
  desktop: "monitor",
  phone: "smartphone",
  tablet: "tablet",
};

/**
 * Pattern 4D: Apple macOS 27 grouped authorized device list + single-device light revoke confirmation
 * (docs/design/patterns/detached-cross-device.md §2, locked #P4 = A, JOURNEYS J4).
 * - Uses 52px inset hairlines between grouped device rows and zero ops jargon.
 * - Clicking "移除授权" opens a lightweight AlertDialog with initial focus LOCKED on "取消"
 *   and explicitly states that existing local copies on the removed device must be cleared locally.
 */
export function AuthorizedDeviceListPanel({
  ref,
  revokeConfirmationMode = "light_confirm",
  devices,
  headerTitle,
  privacyCaption = "资料仅存于你授权的个人设备",
  currentDeviceBadgeLabel = "本机",
  currentDeviceStatusLabel = "使用中",
  revokeActionLabel = "移除授权",
  recentlyRevokedReceipt,
  onRequestRevokeDevice,
  className,
  ...rest
}: AuthorizedDeviceListPanelProps) {
  const [pendingDevice, setPendingDevice] = useState<AuthorizedDeviceItem | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null);
  const confirmedRevokeRef = useRef(false);

  const handleConfirmRevoke = () => {
    if (!pendingDevice) return;
    const targetId = pendingDevice.deviceId;
    confirmedRevokeRef.current = true;
    setPendingDevice(null);
    onRequestRevokeDevice(targetId);
  };

  return (
    <section
      ref={ref}
      aria-label={rest["aria-label"] ?? "已授权设备清单"}
      data-authorized-device-panel=""
      data-revoke-mode={revokeConfirmationMode}
      className={cx(styles.devicesCard, className)}
      {...rest}
    >
      <div className={styles.devicesHead}>
        <h3 ref={headingRef} tabIndex={-1} className={styles.devicesTitle}>
          {headerTitle ?? `已授权设备（${devices.length}）`}
        </h3>
        <span className={styles.devicesCaption}>{privacyCaption}</span>
      </div>

      <ul className={styles.deviceList}>
        {devices.map((device) => (
          <li
            key={device.deviceId}
            data-device-row={device.deviceId}
            data-current-device={device.isCurrentDevice ? "true" : "false"}
            data-presence={device.presence}
            className={styles.deviceRow}
          >
            <div className={styles.deviceRowLeft}>
              <span className={styles.deviceIconBox} aria-hidden="true">
                <Icon name={DEVICE_ICON[device.kind]} size="sm" />
              </span>

              <div className={styles.deviceInfo}>
                <div className={styles.deviceNameRow}>
                  <span className={styles.deviceName}>{device.name}</span>
                  {device.isCurrentDevice ? (
                    <Badge variant="outline">{currentDeviceBadgeLabel}</Badge>
                  ) : null}
                </div>
                <div className={styles.deviceDetail}>{device.statusDetail}</div>
              </div>
            </div>

            <div className={styles.deviceTrail}>
              {device.isCurrentDevice ? (
                <Badge
                  variant="plain"
                  tone="success"
                  leading={<Icon name="check" size="xs" />}
                >
                  {currentDeviceStatusLabel}
                </Badge>
              ) : (
                <Button
                  size="sm"
                  variant="danger-ghost"
                  loading={Boolean(device.revoking)}
                  data-revoke-device={device.deviceId}
                  onClick={(event) => {
                    confirmedRevokeRef.current = false;
                    lastTriggerRef.current = event.currentTarget;
                    setPendingDevice(device);
                  }}
                >
                  {revokeActionLabel}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>

      {recentlyRevokedReceipt ? (
        <div role="status" aria-live="polite" data-revoked-device-receipt="" className={styles.revokedReceipt}>
          <span className={styles.revokedReceiptIcon} aria-hidden="true">
            <Icon name="shield-off" size="xs" />
          </span>
          <div>
            <span className={styles.revokedReceiptLead}>
              已立即移除「{recentlyRevokedReceipt.deviceName}」的设备授权：
            </span>
            <span>
              {recentlyRevokedReceipt.stoppedRunningWork
                ? "该机正在进行的任务已中止，后续无法再接收同步或新指令。"
                : "后续无法再接收同步或新指令。"}
              {recentlyRevokedReceipt.localCopyDisclaimer}
            </span>
          </div>
        </div>
      ) : null}

      {/* Locked #P4 = A: single-step light AlertDialog confirmation with initial focus locked on Cancel */}
      <AlertDialog.Root
        open={pendingDevice !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDevice(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Content
            finalFocus={confirmedRevokeRef.current ? headingRef : lastTriggerRef}
            data-device-revoke-dialog=""
          >
            <AlertDialog.Eyebrow tone="warning" leading={<Icon name="shield-off" size="xs" />}>
              单步轻确认 · 立即收回设备授权
            </AlertDialog.Eyebrow>
            <AlertDialog.Title>
              移除「{pendingDevice?.name ?? ""}」的设备授权？
            </AlertDialog.Title>
            <AlertDialog.Description>
              移除后，该设备正在进行的任务将立即中止，后续无法再接收同步或新指令。注意：此前已存至该设备的本地副本需在原机清理。
            </AlertDialog.Description>
            <AlertDialog.Footer>
              <div className={styles.dialogActionGroup}>
                <AlertDialog.Cancel
                  render={
                    <Button variant="secondary" data-device-revoke-action="cancel">
                      取消
                    </Button>
                  }
                />
                <Button
                  variant="danger"
                  data-device-revoke-action="confirm"
                  onClick={handleConfirmRevoke}
                >
                  立即移除授权
                </Button>
              </div>
            </AlertDialog.Footer>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </section>
  );
}
