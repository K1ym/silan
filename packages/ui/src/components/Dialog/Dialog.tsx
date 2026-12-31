import type { ReactNode } from "react";
import { cn } from "../../lib/cn.ts";
import { BaseDialog } from "../../primitives/BaseDialog.tsx";
import { Button } from "../Button/Button.tsx";
import { Icon } from "../Icon/Icon.tsx";

export interface DialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly subtitle?: string;
  readonly width?: "sm" | "md" | "lg" | "xl";
  readonly size?: "default" | "settings";
  readonly fixedSize?: boolean;
  readonly hideHeader?: boolean;
  readonly bodyClassName?: string;
  readonly children: ReactNode;
}

const DIALOG_WIDTH_CLASSES: Readonly<Record<"sm" | "md" | "lg" | "xl", string>> = {
  sm: "sm:w-[min(440px,calc(100%-32px))]",
  md: "sm:w-[min(520px,calc(100%-32px))]",
  lg: "sm:w-[min(740px,calc(100%-32px))]",
  xl: "sm:w-[min(880px,calc(100%-32px))]",
};

export function Dialog({
  open,
  onOpenChange,
  title,
  subtitle,
  width = "lg",
  size = "default",
  fixedSize = false,
  hideHeader = false,
  bodyClassName,
  children,
}: DialogProps) {
  const isSettingsFixed = size === "settings" || fixedSize;

  return (
    <BaseDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={subtitle}
      panelClassName={cn(
        "fixed z-50 bg-surface flex flex-col overflow-hidden",
        "inset-0 rounded-none sm:inset-auto sm:left-1/2 sm:top-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-sheet sm:max-h-[88%]",
        isSettingsFixed ? "sm:w-[min(860px,92vw)] sm:h-[600px]" : DIALOG_WIDTH_CLASSES[width],
      )}
    >
      {!hideHeader ? (
        <div className="flex items-start justify-between gap-3 px-5 py-3.5 border-b border-hairline shrink-0">
          <div className="min-w-0">
            <h2 className="text-heading font-semibold text-ink">{title}</h2>
            {subtitle ? <p className="text-micro text-ink-muted mt-0.5 text-pretty">{subtitle}</p> : null}
          </div>
          <Button variant="ghost" size="iconSm" aria-label="关闭" onClick={() => onOpenChange(false)}>
            <Icon name="x" size="md" />
          </Button>
        </div>
      ) : null}
      <div
        className={cn(
          "flex-1 min-h-0",
          isSettingsFixed ? "overflow-hidden flex flex-col" : "overflow-y-auto",
          bodyClassName,
        )}
      >
        {children}
      </div>
    </BaseDialog>
  );
}
