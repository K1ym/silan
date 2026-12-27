import { HumanEditCallout, InlineMergeStrip } from "./CoWritingPrimitives.tsx";

export function HumanEditCalloutDefault() {
  return (
    <HumanEditCallout timestampLabel="刚刚">
      11:30 哲学之道 — 沿红叶水岸向银阁寺慢步，预留 40 分钟茶歇。
    </HumanEditCallout>
  );
}

export function InlineMergeStripDefault() {
  return (
    <InlineMergeStrip
      humanText="12:30 岚山筛月料理 — 庭院素斋午餐。"
      agentText="12:30 岚山筛月料理（天龙寺内，周一 11:00–14:00 营业，建议提前预约窗边席）。"
    />
  );
}
