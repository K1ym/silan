import { useState } from "react";
import { Switch } from "./Switch.tsx";

export function StatesAndSizes() {
  const [notify, setNotify] = useState(true);
  const [compact, setCompact] = useState(false);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, alignItems: "flex-start" }}>
      <Switch
        checked={notify}
        onCheckedChange={setNotify}
        label="完成后提醒我"
        description="切到其他页面后，任务落盘时静默通知"
      />
      <Switch checked={compact} onCheckedChange={setCompact} size="sm" label="紧凑行高模式" />
      <Switch defaultChecked={false} disabled label="禁用（关闭）" />
      <Switch defaultChecked disabled label="禁用（开启）" />
    </div>
  );
}
