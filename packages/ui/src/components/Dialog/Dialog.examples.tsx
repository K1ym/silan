import { Dialog } from "./Dialog.tsx";

export function DialogPreviewExample() {
  return (
    <Dialog open={false} onOpenChange={() => {}} title="隐私与权限">
      <div className="p-4 text-sm text-ink-secondary">模型与设备权限管理</div>
    </Dialog>
  );
}
