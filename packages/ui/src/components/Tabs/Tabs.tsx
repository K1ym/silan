import { useMemo } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/cn.ts";
import { BaseTabs, type BaseTabItem } from "../../primitives/BaseTabs.tsx";
import { Icon, type IconName } from "../Icon/Icon.tsx";

const tabListVariants = cva("inline-flex items-center", {
  variants: {
    variant: {
      underline: "gap-4 border-b border-hairline",
      pill: "gap-1 p-1 rounded-pill bg-recessed",
    },
  },
  defaultVariants: {
    variant: "underline",
  },
});

const tabItemVariants = cva("font-medium transition-colors", {
  variants: {
    variant: {
      underline: [
        "relative -mb-px border-b-2 border-transparent text-ink-muted hover:text-ink-secondary",
        "data-[active]:border-accent data-[active]:text-ink data-[active]:font-semibold",
      ].join(" "),
      pill: [
        "rounded-pill text-ink-secondary hover:text-ink",
        "data-[active]:bg-surface-elevated data-[active]:text-ink data-[active]:shadow-[var(--shadow-card)]",
      ].join(" "),
    },
    size: {
      sm: "text-caption",
      md: "text-ui",
    },
  },
  compoundVariants: [
    { variant: "underline", size: "sm", className: "pb-2 pt-1 px-0.5" },
    { variant: "underline", size: "md", className: "pb-2.5 pt-1.5 px-1" },
    { variant: "pill", size: "sm", className: "h-7 px-3" },
    { variant: "pill", size: "md", className: "h-8 px-3.5" },
  ],
  defaultVariants: {
    variant: "underline",
    size: "sm",
  },
});

export type TabsVariant = NonNullable<VariantProps<typeof tabItemVariants>["variant"]>;
export type TabsSize = NonNullable<VariantProps<typeof tabItemVariants>["size"]>;

export interface TabItem {
  readonly value: string;
  readonly label: string;
  readonly icon?: IconName;
  readonly count?: number;
  readonly disabled?: boolean;
}

export interface TabsProps {
  readonly value?: string;
  readonly defaultValue?: string;
  readonly onValueChange?: (value: string) => void;
  readonly variant?: TabsVariant;
  readonly size?: TabsSize;
  readonly items: readonly TabItem[];
  readonly ariaLabel?: string;
  readonly className?: string;
}

export function Tabs({
  value,
  defaultValue,
  onValueChange,
  variant = "underline",
  size = "sm",
  items,
  ariaLabel,
  className,
}: TabsProps) {
  const mappedItems = useMemo<BaseTabItem[]>(
    () =>
      items.map((item) => ({
        value: item.value,
        label: item.label,
        icon: item.icon ? <Icon name={item.icon} size="sm" /> : undefined,
        count: item.count,
        disabled: item.disabled,
      })),
    [items],
  );

  return (
    <BaseTabs
      value={value}
      defaultValue={defaultValue}
      onValueChange={onValueChange}
      items={mappedItems}
      ariaLabel={ariaLabel}
      className={cn("inline-block", className)}
      listClassName={tabListVariants({ variant })}
      tabClassName={tabItemVariants({ variant, size })}
    />
  );
}
