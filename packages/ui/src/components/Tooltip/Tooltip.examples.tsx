import { Button } from "../Button/Button.tsx";
import { Tooltip, TooltipProvider } from "./Tooltip.tsx";

export function TooltipExample() {
  return (
    <TooltipProvider>
      <Tooltip content="唤起 Silan 对话" shortcut="⌘J">
        <Button variant="secondary" size="sm">
          悬停查看提示
        </Button>
      </Tooltip>
    </TooltipProvider>
  );
}
