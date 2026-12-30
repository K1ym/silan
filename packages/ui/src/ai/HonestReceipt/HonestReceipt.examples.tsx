import { HonestReceipt } from "./HonestReceipt.tsx";

export function HonestReceiptExample() {
  return (
    <HonestReceipt
      status="done"
      headline="动态笔记已更新（第 2 版）"
      detail="新增 1 段回信草稿，你的手改已保留；尚未发送外部邮件。"
      artifactLabel="打开原稿"
      onOpenArtifact={() => {}}
      onUndo={() => {}}
    />
  );
}
