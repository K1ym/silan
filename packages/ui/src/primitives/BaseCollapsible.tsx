import type { ReactNode } from "react";
import { Collapsible as BaseUiCollapsible } from "@base-ui/react/collapsible";
import { cn } from "../lib/cn.ts";

export interface BaseCollapsibleProps {
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly trigger: ReactNode;
  readonly triggerClassName?: string;
  readonly children: ReactNode;
  readonly panelClassName?: string;
  readonly className?: string;
}

export function BaseCollapsible({
  open,
  defaultOpen = true,
  onOpenChange,
  trigger,
  triggerClassName,
  children,
  panelClassName,
  className,
}: BaseCollapsibleProps) {
  return (
    <BaseUiCollapsible.Root
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
      className={className}
    >
      <BaseUiCollapsible.Trigger className={cn("outline-none cursor-pointer", triggerClassName)}>
        {trigger}
      </BaseUiCollapsible.Trigger>
      <BaseUiCollapsible.Panel className={cn("overflow-hidden", panelClassName)}>
        {children}
      </BaseUiCollapsible.Panel>
    </BaseUiCollapsible.Root>
  );
}
