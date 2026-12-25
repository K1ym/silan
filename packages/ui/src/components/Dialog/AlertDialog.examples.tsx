import { useState } from "react";
import { Button } from "../Button/Button.tsx";
import { AlertDialog } from "./AlertDialog.tsx";

export function IrreversibleForgetConfirmation() {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("等待操作");

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
      <AlertDialog.Root open={open} onOpenChange={setOpen}>
        <AlertDialog.Trigger render={<Button variant="danger-ghost">彻底遗忘此空间</Button>} />
        <AlertDialog.Portal>
          <AlertDialog.Content>
            <AlertDialog.Eyebrow tone="danger">立即生效 · 无法撤回</AlertDialog.Eyebrow>
            <AlertDialog.Title>彻底遗忘「个人体检记录」？</AlertDialog.Title>
            <AlertDialog.Description>
              将物理清理此空间内的全部笔记、对话、记忆索引与本地恢复快照，无法找回。如果只是暂时不想看到，可以选择「归档」。此前已导出到其他位置的文件不受影响。
            </AlertDialog.Description>
            <AlertDialog.Footer split>
              <Button
                variant="secondary"
                onClick={() => {
                  setStatus("已改为归档");
                  setOpen(false);
                }}
              >
                改为归档
              </Button>
              <div style={{ display: "inline-flex", gap: 8 }}>
                <AlertDialog.Cancel render={<Button variant="secondary">取消</Button>} />
                <AlertDialog.Action
                  render={
                    <Button variant="danger" onClick={() => setStatus("已确认彻底遗忘")}>
                      彻底遗忘此空间
                    </Button>
                  }
                />
              </div>
            </AlertDialog.Footer>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
      <span style={{ fontSize: 12, color: "var(--color-text-tertiary)" }}>状态：{status}</span>
    </div>
  );
}
