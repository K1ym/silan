import { Archive, FolderInput, Trash2 } from "lucide-react";
import { FloatingDock } from "./FloatingDock.tsx";

export function DefaultFloatingDock() {
  return (
    <FloatingDock
      count={3}
      actions={[
        { id: "archive", label: "归档", icon: <Archive className="size-3.5" />, onClick: () => {} },
        { id: "move", label: "移动", icon: <FolderInput className="size-3.5" />, onClick: () => {} },
        { id: "delete", label: "删除", icon: <Trash2 className="size-3.5" />, variant: "destructive", onClick: () => {} },
      ]}
      onClear={() => {}}
    />
  );
}
