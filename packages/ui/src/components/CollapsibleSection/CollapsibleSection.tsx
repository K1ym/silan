import type { ReactNode } from "react";
import { BaseCollapsible } from "../../primitives/BaseCollapsible.tsx";

export interface CollapsibleSectionProps {
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly trigger: ReactNode;
  readonly triggerClassName?: string;
  readonly children: ReactNode;
  readonly panelClassName?: string;
  readonly className?: string;
}

export function CollapsibleSection(props: CollapsibleSectionProps) {
  return <BaseCollapsible {...props} />;
}
