import { useState } from "react";
import { Button } from "../../components/index.ts";
import { RemoteExecutionAttributionBar } from "./RemoteExecutionAttributionBar.tsx";

export function CrossDeviceHandoffAttribution() {
  const [stopped, setStopped] = useState(false);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {stopped ? (
        <div>
          <Button size="sm" variant="secondary" onClick={() => setStopped(false)}>
            恢复远端处理演示
          </Button>
        </div>
      ) : null}

      <RemoteExecutionAttributionBar
        executorDeviceName="家用电脑"
        executorDeviceKind="desktop"
        runStatus="working"
        stopped={stopped}
        elapsedLabel="01:08"
        taskSummary={
          stopped
            ? "已向家用电脑发出即时停止指令，后续筛选已中止；此前挑选出的 12 张清晰合影已完好保留。"
            : "正在按月份整理「2026 家庭相册」中的 48 张原图并挑出清晰合影，完成后结果会直接回到本机。"
        }
        dataLocalityNote="仅你的设备可解密 · 原图保留在家用电脑本地"
        onStopRemote={() => setStopped(true)}
        onInspectProgress={() => {}}
      />
    </div>
  );
}
