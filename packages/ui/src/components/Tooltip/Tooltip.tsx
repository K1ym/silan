import type { ReactNode } from "react";
import {
  BaseTooltip,
  BaseTooltipProvider,
} from "../../primitives/BaseTooltip.tsx";

export interface TooltipProviderProps {
  readonly delay?: number;
  readonly closeDelay?: number;
  readonly timeout?: number;
  readonly children?: ReactNode;
}

export function TooltipProvider(props: TooltipProviderProps) {
  return <BaseTooltipProvider {...props} />;
}

export interface TooltipProps {
  readonly content: ReactNode;
  readonly shortcut?: string;
  readonly side?: "top" | "right" | "bottom" | "left";
  readonly delay?: number;
  readonly disabled?: boolean;
  readonly children: ReactNode;
}

export function Tooltip({
  content,
  shortcut,
  side = "top",
  delay,
  disabled = false,
  children,
}: TooltipProps) {
  const renderedContent = shortcut ? (
    <span className="inline-flex items-center gap-1.5">
      <span>{content}</span>
      <kbd className="font-mono text-micro opacity-75">{shortcut}</kbd>
    </span>
  ) : (
    content
  );

  return (
    <BaseTooltip
      content={renderedContent}
      side={side}
      delay={delay}
      disabled={disabled}
    >
      {children}
    </BaseTooltip>
  );
}
