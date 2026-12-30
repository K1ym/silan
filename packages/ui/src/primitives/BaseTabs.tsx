import type { ReactNode } from "react";
import { Tabs as BaseUiTabs } from "@base-ui/react/tabs";
import { cn } from "../lib/cn.ts";

export interface BaseTabItem {
  readonly value: string;
  readonly label: ReactNode;
  readonly icon?: ReactNode;
  readonly count?: number;
  readonly disabled?: boolean;
}

export interface BaseTabsProps {
  readonly value?: string;
  readonly defaultValue?: string;
  readonly onValueChange?: (value: string) => void;
  readonly items: readonly BaseTabItem[];
  readonly orientation?: "horizontal" | "vertical";
  readonly ariaLabel?: string;
  readonly className?: string;
  readonly listClassName?: string;
  readonly tabClassName?: string;
  readonly children?: ReactNode;
}

export function BaseTabs({
  value,
  defaultValue,
  onValueChange,
  items,
  orientation = "horizontal",
  ariaLabel,
  className,
  listClassName,
  tabClassName,
  children,
}: BaseTabsProps) {
  return (
    <BaseUiTabs.Root
      value={value}
      defaultValue={defaultValue}
      orientation={orientation}
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange?.(next);
      }}
      className={className}
    >
      <BaseUiTabs.List
        aria-label={ariaLabel}
        className={cn("inline-flex items-center", listClassName)}
      >
        {items.map((item) => (
          <BaseUiTabs.Tab
            key={item.value}
            value={item.value}
            disabled={item.disabled}
            className={cn(
              "inline-flex items-center justify-center gap-1.5 whitespace-nowrap select-none cursor-pointer outline-none transition-colors",
              "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
              "disabled:opacity-45 disabled:cursor-not-allowed",
              tabClassName,
            )}
          >
            {item.icon ? <span className="shrink-0 flex items-center">{item.icon}</span> : null}
            <span>{item.label}</span>
            {typeof item.count === "number" ? (
              <span className="text-micro text-ink-muted tabular-nums">{item.count}</span>
            ) : null}
          </BaseUiTabs.Tab>
        ))}
      </BaseUiTabs.List>
      {children}
    </BaseUiTabs.Root>
  );
}
