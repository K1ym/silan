import { QuotaMeter } from "./QuotaMeter.tsx";

export function DefaultQuotaMeter() {
  return (
    <QuotaMeter
      label="本机加密存储空间"
      usedLabel="6.4 GB"
      totalLabel="20 GB"
      percent={32}
      segments={[
        { id: "notes", label: "文档与笔记", percent: 14, valueLabel: "2.8 GB", tone: "primary" },
        { id: "media", label: "附件与原件", percent: 12, valueLabel: "2.4 GB", tone: "secondary" },
        { id: "snapshots", label: "加密快照", percent: 6, valueLabel: "1.2 GB", tone: "neutral" },
      ]}
    />
  );
}
