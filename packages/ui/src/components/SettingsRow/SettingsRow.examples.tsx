import { Switch } from "../Switch/Switch.tsx";
import { PropertyList, SettingsRow } from "./SettingsRow.tsx";

export function DefaultSettingsRow() {
  return (
    <div className="flex flex-col divide-y divide-border/60">
      <SettingsRow
        title="自动留存增量快照"
        description="每次批量整理前自动生成本机可回滚快照"
        control={<Switch size="sm" defaultChecked aria-label="自动留存增量快照" />}
      />
      <PropertyList
        items={[
          { id: "p1", label: "加密状态", value: "本机密钥已校验" },
          { id: "p2", label: "最近快照", value: "2026-12-26 14:10", mono: true },
        ]}
      />
    </div>
  );
}
