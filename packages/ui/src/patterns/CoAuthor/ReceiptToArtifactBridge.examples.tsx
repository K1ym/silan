import { useState } from "react";
import { HonestReceipt } from "../../ai/index.ts";
import { Button, Icon } from "../../components/index.ts";
import { ReceiptToArtifactBridge } from "./ReceiptToArtifactBridge.tsx";

export function ReceiptToLiveArtifactHandover() {
  const [opened, setOpened] = useState(false);
  const [withIcon, setWithIcon] = useState(true);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Button size="sm" variant="secondary" onClick={() => setWithIcon((prev) => !prev)}>
          {withIcon ? "切至源图标静默空态" : "恢复缓存源图标"}
        </Button>
        {opened ? (
          <Button size="sm" variant="ghost" onClick={() => setOpened(false)}>
            重置打开态
          </Button>
        ) : null}
      </div>

      <ReceiptToArtifactBridge
        receiptSlot={
          <HonestReceipt
            receiptKind="rejected"
            statusTag="未发送"
            committedLine="已更新「花材进货核价单」并保留上期报价记录。"
            committedSourceIcon={
              withIcon ? { kind: "file_type", label: "动态笔记", iconNode: <Icon name="file-text" size="xs" /> } : null
            }
            remainingLine="供货商确认邮件留在草稿箱，等待你核对后再发。"
            replayForbidden={false}
            artifactAction={{
              label: "打开原件",
              onOpen: () => setOpened(true),
            }}
          />
        }
        targetArtifact={{
          kind: "note",
          id: "note-flower-pricing",
          title: "花材进货核价单",
          revision: 5,
          metaLabel: "动态笔记 · 第 5 版 · 刚刚更新",
          sourceIcon: withIcon
            ? { kind: "file_type", label: "动态笔记", iconNode: <Icon name="file-text" size="xs" /> }
            : null,
        }}
        isTargetCurrentlyOpen={opened}
        onOpenTarget={() => setOpened(true)}
      />
    </div>
  );
}
