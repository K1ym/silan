import { createContext, createElement, useContext, useId, type ReactNode } from "react";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { motion } from "motion/react";
import { cn } from "../lib/cn";
import { SILAN_SPRING_GLIDE, SILAN_TRANSITION_INSTANT } from "../lib/motionPresets";
import { useSilanReducedMotion } from "./SilanMotionProvider";

export type TabsVariant = "underline" | "pill" | "segmented";
export type TabsSize = "sm" | "md";

interface TabsStyleContextValue {
  variant: TabsVariant;
  size: TabsSize;
  orientation: "horizontal" | "vertical";
  indicatorId: string;
}

const TabsStyleContext = createContext<TabsStyleContextValue>({
  variant: "underline",
  size: "md",
  orientation: "horizontal",
  indicatorId: "silan-tabs-indicator",
});

export interface TabsProps extends Omit<BaseTabs.Root.Props, "className"> {
  variant?: TabsVariant;
  size?: TabsSize;
  className?: string;
}

export type TabsRootProps = TabsProps;

/**
 * Headless accessible Tabs wrapping `@base-ui/react/tabs` with physical `layoutId` spring highlight.
 * Supports `underline`, `pill`, and `segmented` variants with full keyboard navigation.
 */
export function Tabs({
  variant = "underline",
  size = "md",
  orientation = "horizontal",
  className,
  children,
  ...props
}: TabsProps) {
  const indicatorId = useId();

  return (
    <TabsStyleContext.Provider value={{ variant, size, orientation, indicatorId }}>
      <BaseTabs.Root
        orientation={orientation}
        data-silan-control="tabs"
        data-variant={variant}
        className={cn(
          orientation === "vertical" ? "flex items-start gap-4" : "flex flex-col",
          className,
        )}
        {...props}
      >
        {children}
      </BaseTabs.Root>
    </TabsStyleContext.Provider>
  );
}

export const TabsRoot = Tabs;

export interface TabsListProps extends Omit<BaseTabs.List.Props, "className"> {
  className?: string;
}

export function TabsList({ className, children, ...props }: TabsListProps) {
  const { variant, orientation } = useContext(TabsStyleContext);
  const isVertical = orientation === "vertical";

  return (
    <BaseTabs.List
      data-silan-control="tabs-list"
      className={cn(
        "relative inline-flex select-none",
        isVertical ? "flex-col items-stretch" : "items-center",
        variant === "underline" &&
          (isVertical ? "gap-0.5 border-l border-line" : "gap-1 border-b border-line"),
        variant === "pill" && "mat-segmented gap-0.5 rounded-full p-0.5",
        variant === "segmented" && "mat-segmented gap-0.5 rounded-row p-0.5",
        className,
      )}
      {...props}
    >
      {children}
    </BaseTabs.List>
  );
}

export interface TabsTriggerProps extends Omit<BaseTabs.Tab.Props, "className" | "render" | "children"> {
  icon?: ReactNode;
  badge?: ReactNode;
  className?: string;
  children?: ReactNode;
}

export function TabsTrigger({
  icon,
  badge,
  className,
  children,
  ...props
}: TabsTriggerProps) {
  const { variant, size, orientation, indicatorId } = useContext(TabsStyleContext);
  const reducedMotion = useSilanReducedMotion();
  const isVertical = orientation === "vertical";

  return (
    <BaseTabs.Tab
      data-silan-control="tabs-trigger"
      className={cn(
        "relative z-10 inline-flex cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap outline-none transition-colors duration-fast",
        "focus-visible:ring-2 focus-visible:ring-ring-accent data-[disabled]:pointer-events-none data-[disabled]:opacity-45",
        variant === "underline" && [
          "rounded-control text-ink-3 hover:text-ink data-[active]:font-medium data-[active]:text-ink",
          isVertical && "justify-start",
          size === "sm" ? "px-2.5 py-1.5 text-meta" : "px-3 py-2 text-ui",
        ],
        variant === "pill" && [
          "rounded-full font-medium text-ink-3 hover:text-ink-2 data-[active]:text-ink",
          size === "sm" ? "h-6.5 px-2.5 text-meta" : "h-7 px-3 text-ui",
        ],
        variant === "segmented" && [
          "rounded-control font-medium text-ink-3 hover:text-ink-2 data-[active]:text-ink",
          size === "sm" ? "h-6.5 px-2.5 text-meta" : "h-7 px-3 text-ui",
        ],
        className,
      )}
      render={(tabProps, state) =>
        createElement(
          "button",
          { type: "button", ...(tabProps as Record<string, unknown>) },
          state.active && (
            <motion.span
              aria-hidden="true"
              layoutId={indicatorId}
              transition={reducedMotion ? SILAN_TRANSITION_INSTANT : SILAN_SPRING_GLIDE}
              className={cn(
                "pointer-events-none absolute",
                variant === "underline" &&
                  (isVertical
                    ? "-left-px inset-y-1 w-0.5 rounded-full bg-accent"
                    : "inset-x-0 -bottom-px h-0.5 rounded-full bg-accent"),
                variant === "pill" && "inset-0 -z-10 rounded-full bg-surface shadow-hairline",
                variant === "segmented" && "inset-0 -z-10 rounded-control bg-surface shadow-hairline",
              )}
            />
          ),
          <span className="relative z-10 inline-flex items-center gap-1.5">
            {icon && (
              <span aria-hidden="true" className="inline-flex shrink-0 items-center">
                {icon}
              </span>
            )}
            <span>{children}</span>
            {badge}
          </span>,
        )
      }
      {...props}
    />
  );
}

export interface TabsContentProps extends Omit<BaseTabs.Panel.Props, "className"> {
  className?: string;
}

export function TabsContent({ className, ...props }: TabsContentProps) {
  const { orientation } = useContext(TabsStyleContext);

  return (
    <BaseTabs.Panel
      data-silan-control="tabs-content"
      className={cn(
        "min-w-0 flex-1 rounded-control outline-none focus-visible:ring-2 focus-visible:ring-ring-accent",
        orientation === "horizontal" && "pt-3",
        className,
      )}
      {...props}
    />
  );
}

export interface TabItem {
  value: string;
  label: ReactNode;
  content: ReactNode;
  icon?: ReactNode;
  badge?: ReactNode;
  disabled?: boolean;
}

export interface SimpleTabsProps extends Omit<TabsProps, "children"> {
  items: readonly TabItem[];
  activateOnFocus?: boolean;
  keepMounted?: boolean;
  listClassName?: string;
  contentClassName?: string;
}

/**
 * Declarative convenience wrapper over `Tabs`, `TabsList`, `TabsTrigger`, and `TabsContent`.
 */
export function SimpleTabs({
  items,
  defaultValue,
  value,
  activateOnFocus,
  keepMounted,
  listClassName,
  contentClassName,
  ...props
}: SimpleTabsProps) {
  if (items.length === 0) return null;
  const fallbackDefault =
    value === undefined && defaultValue === undefined
      ? items.find((item) => !item.disabled)?.value ?? items[0]?.value
      : defaultValue;

  return (
    <Tabs value={value} defaultValue={fallbackDefault} {...props}>
      <TabsList activateOnFocus={activateOnFocus} className={listClassName}>
        {items.map((item) => (
          <TabsTrigger
            key={item.value}
            value={item.value}
            disabled={item.disabled}
            icon={item.icon}
            badge={item.badge}
          >
            {item.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {items.map((item) => (
        <TabsContent
          key={item.value}
          value={item.value}
          keepMounted={keepMounted}
          className={contentClassName}
        >
          {item.content}
        </TabsContent>
      ))}
    </Tabs>
  );
}
