import { StatusDot } from "./StatusDot.tsx";

export function FiveLiveExecutionStates() {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 18, alignItems: "center" }}>
      <StatusDot status="thinking" />
      <StatusDot status="working" label="处理中 · 核对 3 份报价单" />
      <StatusDot status="waiting" />
      <StatusDot status="done" />
      <StatusDot status="error" />
    </div>
  );
}
