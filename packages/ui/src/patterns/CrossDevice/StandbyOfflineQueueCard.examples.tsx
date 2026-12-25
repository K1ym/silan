import { useState } from "react";
import { Button, Icon } from "../../components/index.ts";
import {
  StandbyOfflineQueueCard,
  type StandbyQueuedItem,
} from "./StandbyOfflineQueueCard.tsx";

const INITIAL_ITEMS: readonly StandbyQueuedItem[] = [
  {
    id: "q-1",
    summary: "整理「2026 家庭相册」并挑出旅行合影",
    queuedAtLabel: "14:22 暂存",
    canCancel: true,
  },
];

export function LidClosedEncryptedStandbyQueue() {
  const [items, setItems] = useState<readonly StandbyQueuedItem[]>(INITIAL_ITEMS);
  const [seq, setSeq] = useState(2);

  return (
    <StandbyOfflineQueueCard
      targetDeviceName="家用电脑"
      queuedItems={items}
      onCancelQueuedItem={(id) => setItems((prev) => prev.filter((item) => item.id !== id))}
      footerActionsSlot={
        <Button
          size="sm"
          variant="ghost"
          leading={<Icon name="plus" size="xs" />}
          onClick={() => {
            const nextIdx = seq;
            setSeq((n) => n + 1);
            setItems((prev) => [
              ...prev,
              {
                id: `q-${nextIdx}`,
                summary: `汇总「本周家庭开销」收据照片（第 ${nextIdx} 项）`,
                queuedAtLabel: "刚刚暂存",
                canCancel: true,
              },
            ]);
          }}
        >
          新增暂存请求
        </Button>
      }
    />
  );
}
