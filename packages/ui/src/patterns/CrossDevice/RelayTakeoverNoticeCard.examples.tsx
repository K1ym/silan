import { useState } from "react";
import { Button } from "../../components/index.ts";
import { RelayTakeoverNoticeCard } from "./RelayTakeoverNoticeCard.tsx";

export function NonBlockingRelayTakeoverNotice() {
  const [mode, setMode] = useState<"replaced" | "readonly" | "reclaimed">("replaced");

  if (mode === "reclaimed") {
    return (
      <div
        style={{
          padding: "14px 16px",
          borderRadius: "var(--radius-lg)",
          backgroundColor: "var(--color-bg-elevated)",
          boxShadow: "var(--shadow-sm)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
          fontSize: 13,
          color: "var(--color-text-secondary)",
        }}
      >
        <span>本机已重新接管主工作连接，「书房台式机」已暂停同步以防同时改写冲突。</span>
        <Button size="sm" variant="secondary" onClick={() => setMode("replaced")}>
          再次演示被接管
        </Button>
      </div>
    );
  }

  return (
    <RelayTakeoverNoticeCard
      replacedByDeviceName="书房台式机"
      replacedAtLabel="14:28"
      autoReconnectStopped
      readOnlyActive={mode === "readonly"}
      onKeepReadOnly={() => setMode("readonly")}
      onReclaimThisDevice={() => setMode("reclaimed")}
    />
  );
}
