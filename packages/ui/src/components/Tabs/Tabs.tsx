import type { ReactNode } from "react";
import { createContext, useContext } from "react";
import { cx } from "../../foundation/index.ts";
import { TabsPrimitive } from "../../primitives/index.ts";
import styles from "./Tabs.module.css";

export type TabsVariant = "plain" | "underline" | "pill";

export interface TabsProps {
  /** Craft pure-text (zero jitter), underline (2px indicator), or soft neutral pill. */
  variant?: TabsVariant;
  accentIndicator?: boolean;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  activationMode?: "automatic" | "manual";
  className?: string;
  children: ReactNode;
}

export interface TabsListProps {
  "aria-label"?: string;
  className?: string;
  children: ReactNode;
}

export interface TabsTabProps {
  value: string;
  label?: string;
  count?: number;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

export interface TabsContentProps {
  value: string;
  keepMounted?: boolean;
  className?: string;
  children: ReactNode;
}

interface TabsCtx {
  variant: TabsVariant;
  accentIndicator: boolean;
  activateOnFocus: boolean;
}

const TabsContext = createContext<TabsCtx>({
  variant: "plain",
  accentIndicator: false,
  activateOnFocus: true,
});

function TabsRoot({
  variant = "plain",
  accentIndicator = false,
  value,
  defaultValue,
  onValueChange,
  activationMode = "automatic",
  className,
  children,
}: TabsProps) {
  return (
    <TabsContext.Provider
      value={{ variant, accentIndicator, activateOnFocus: activationMode === "automatic" }}
    >
      <TabsPrimitive.Root
        value={value}
        defaultValue={defaultValue}
        onValueChange={(next) => {
          if (typeof next === "string") onValueChange?.(next);
        }}
        data-variant={variant}
        className={className}
      >
        {children}
      </TabsPrimitive.Root>
    </TabsContext.Provider>
  );
}

function TabsList({ "aria-label": ariaLabel, className, children }: TabsListProps) {
  const { variant, accentIndicator, activateOnFocus } = useContext(TabsContext);
  return (
    <TabsPrimitive.List
      aria-label={ariaLabel}
      activateOnFocus={activateOnFocus}
      className={cx(
        styles.list,
        variant === "plain" && styles.listPlain,
        variant === "underline" && styles.listUnderline,
        variant === "pill" && styles.listPill,
        className,
      )}
    >
      {children}
      {variant === "underline" ? (
        <TabsPrimitive.Indicator
          className={cx(styles.indicator, accentIndicator && styles.indicatorAccent)}
        />
      ) : null}
    </TabsPrimitive.List>
  );
}

function TabsTab({ value, label, count, disabled = false, className, children }: TabsTabProps) {
  const { variant } = useContext(TabsContext);
  const reserveLabel = label ?? (typeof children === "string" ? children : undefined);

  return (
    <TabsPrimitive.Tab
      value={value}
      disabled={disabled}
      data-label={variant === "plain" ? reserveLabel : undefined}
      className={cx(
        variant === "plain" && styles.tabPlain,
        variant === "underline" && styles.tabUnderline,
        variant === "pill" && styles.tabPill,
        className,
      )}
    >
      <span>{children}</span>
      {count !== undefined ? <span className={styles.count}>{count}</span> : null}
    </TabsPrimitive.Tab>
  );
}

function TabsContent({ value, keepMounted = false, className, children }: TabsContentProps) {
  return (
    <TabsPrimitive.Panel value={value} keepMounted={keepMounted} className={cx(styles.panel, className)}>
      {children}
    </TabsPrimitive.Panel>
  );
}

export const Tabs = {
  Root: TabsRoot,
  List: TabsList,
  Tab: TabsTab,
  Content: TabsContent,
};
