import { Button } from "../Button/Button.tsx";
import { DropdownMenu } from "./DropdownMenu.tsx";

export function DropdownMenuExample() {
  return (
    <DropdownMenu
      trigger={<Button variant="ghost" size="xs">添加内容块</Button>}
      items={[
        { id: "paragraph", label: "段落", icon: "plus", onSelect: () => {} },
        { id: "table", label: "表格", icon: "table", onSelect: () => {} },
      ]}
    />
  );
}
