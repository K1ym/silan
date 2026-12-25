import { useState } from "react";
import { Button } from "../../components/index.ts";
import {
  AuthorizedDeviceListPanel,
  type AuthorizedDeviceItem,
  type RevokedDeviceReceipt,
} from "./AuthorizedDeviceListPanel.tsx";

const INITIAL_DEVICES: readonly AuthorizedDeviceItem[] = [
  {
    deviceId: "dev-mac",
    name: "MacBook Air",
    kind: "laptop",
    isCurrentDevice: true,
    presence: "online",
    statusDetail: "在线 · 当前主工作设备",
  },
  {
    deviceId: "dev-imac",
    name: "家用电脑（客厅台式机）",
    kind: "desktop",
    isCurrentDevice: false,
    presence: "busy",
    statusDetail: "在线 · 正在处理相册整理 · 刚刚活跃",
  },
  {
    deviceId: "dev-phone",
    name: "iPhone 17 Pro",
    kind: "phone",
    isCurrentDevice: false,
    presence: "offline",
    statusDetail: "上次连接 18 分钟前 · 可远程查看与确认",
  },
];

const INITIAL_RECEIPT: RevokedDeviceReceipt = {
  deviceName: "旧工作电脑",
  stoppedRunningWork: true,
  localCopyDisclaimer: "（此前已存至该机的本地副本需在原机清理。）",
};

export function GroupedDevicesWithSingleRevoke() {
  const [devices, setDevices] = useState<readonly AuthorizedDeviceItem[]>(INITIAL_DEVICES);
  const [receipt, setReceipt] = useState<RevokedDeviceReceipt | null>(INITIAL_RECEIPT);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {devices.length < INITIAL_DEVICES.length ? (
        <div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setDevices(INITIAL_DEVICES);
              setReceipt(INITIAL_RECEIPT);
            }}
          >
            恢复演示设备清单
          </Button>
        </div>
      ) : null}

      <AuthorizedDeviceListPanel
        devices={devices}
        recentlyRevokedReceipt={receipt}
        onRequestRevokeDevice={(deviceId) => {
          const target = devices.find((d) => d.deviceId === deviceId);
          if (!target) return;
          setDevices((prev) => prev.filter((d) => d.deviceId !== deviceId));
          setReceipt({
            deviceName: target.name,
            stoppedRunningWork: target.presence === "busy",
            localCopyDisclaimer: "（此前已存至该机的本地副本需在原机清理。）",
          });
        }}
      />
    </div>
  );
}
