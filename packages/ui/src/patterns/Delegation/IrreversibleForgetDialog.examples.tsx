import { useRef, useState } from "react";
import { Button, Icon } from "../../components/index.ts";
import { IrreversibleForgetDialog } from "./IrreversibleForgetDialog.tsx";

export function SafeFocusIrreversibleForget() {
  const [open, setOpen] = useState(false);
  const [outcome, setOutcome] = useState("尚未触发（打开时初始焦点将强制锁定在「取消」）");
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
      <Button
        ref={triggerRef}
        variant="danger-ghost"
        leading={<Icon name="trash-2" size="xs" />}
        onClick={() => setOpen(true)}
      >
        打开「彻底遗忘」安全确认框
      </Button>

      <span style={{ fontSize: 12, color: "var(--color-text-tertiary)" }}>{outcome}</span>

      <IrreversibleForgetDialog
        open={open}
        targetName="个人体检记录"
        externalCopyBoundaryNote="此前已发送给他人或导出到其他位置的副本不受影响。"
        returnFocusRef={triggerRef}
        onArchiveInstead={() => {
          setOutcome("已改为「归档」收纳，随时可重新唤醒。");
          setOpen(false);
        }}
        onCancel={() => {
          setOutcome("已安全取消，焦点已归还至触发按钮。");
          setOpen(false);
        }}
        onConfirmForget={() => {
          setOutcome("已确认物理清理受控范围原件、索引与本地快照。");
          setOpen(false);
        }}
      />
    </div>
  );
}
