import { useState } from "react";
import { MemoryPlainRow, ModelKeySetupCard } from "./ModelKeySetupCard.tsx";

export function ModelKeySetupDefault() {
  return (
    <ModelKeySetupCard
      defaultApiKey="sk-ant-api03-9xK2mP7vQ4nL8f2a"
      vaultStatusText="已加密保存在本机保险库"
    />
  );
}

export function MemoryPlainRowListExample() {
  const [items, setItems] = useState([
    { id: "m1", content: "旅行日程倾向预留午后步行与安静茶歇时间", meta: "来自京都秋行 · 12月24日" },
    { id: "m2", content: "周报与提案保持简明要点，不堆砌行业套话", meta: "来自工作室随笔 · 12月20日" },
  ]);

  return (
    <div className="flex flex-col rounded-2xl border border-border bg-card px-4 py-1">
      {items.map((item) => (
        <MemoryPlainRow
          key={item.id}
          content={item.content}
          meta={item.meta}
          onDelete={() => setItems((prev) => prev.filter((x) => x.id !== item.id))}
        />
      ))}
    </div>
  );
}
