import { useState } from "react";
import { Checkbox } from "./Checkbox.tsx";

const ALL_ITEMS = ["notes", "quotes", "receipts"];

export function IndeterminateParentAndChildren() {
  const [selected, setSelected] = useState<string[]>(["notes", "quotes"]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 360 }}>
      <Checkbox.Group value={selected} onValueChange={setSelected} allValues={ALL_ITEMS}>
        <Checkbox parent label="待归档的装修资料（半选自动联动）" />
        <Checkbox value="notes" indent label="客厅照明与开关点位笔记" />
        <Checkbox value="quotes" indent label="四家橱柜防潮层报价对比" />
        <Checkbox value="receipts" indent label="水电预埋验收记录与收据" />
      </Checkbox.Group>

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <Checkbox
          shape="circle"
          size="lg"
          tone="neutral"
          defaultChecked
          label="周六上午联系花艺工作室确认洋桔梗与绣球到货时间（首行基线对齐测试）"
        />
        <Checkbox invalid label="请先确认本地目录范围后再继续" />
        <Checkbox disabled label="只读归档项不可更改" />
      </div>
    </div>
  );
}
