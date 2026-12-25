import type { HTMLAttributes, ReactNode, Ref } from "react";
import { createContext, useContext } from "react";
import { cx } from "../../foundation/index.ts";
import { TabsPrimitive } from "../../primitives/index.ts";
import styles from "./Tabs.module.css";

export type TabsVariant = "plain" | "underline" | "pill";

export interface TabsProps extends Omit<HTMLAttributes<HTMLDivElement>, "defaultValue"> {
  ref?: Ref<HTMLDivElement>;
  /** Craft pure-text (zero jitter), underline (2px indicator), or soft neutral pill. */
  variant?: TabsVariant;
  accentIndicator?: boolean;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  activationMode?: "automatic" | "manual";
  children: ReactNode;
}

export interface TabsListProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

export interface TabsTabProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  value: string;
  label?: string;
  count?: number;
  disabled?: boolean;
  children: ReactNode;
}

export interface TabsContentProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  value: string;
  keepMounted?: boolean;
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
  ref,
  variant = "plain",
  accentIndicator = false,
  value,
  defaultValue,
  onValueChange,
  activationMode = "automatic",
  className,
  children,
  ...rest
}: TabsProps) {
  return (
    <TabsContext.Provider
      value={{ variant, accentIndicator, activateOnFocus: activationMode === "automatic" }}
    >
      <TabsPrimitive.Root
        ref={ref}
        value={value}
        defaultValue={defaultValue}
        onValueChange={(next) => {
          if (typeof next === "string") onValueChange?.(next);
        }}
        data-variant={variant}
        className={className}
        {...rest}
      >
        {children}
      </TabsPrimitive.Root>
    </TabsContext.Provider>
  );
}

function TabsList({ ref, className, children, ...rest }: TabsListProps) {
  const { variant, accentIndicator, activateOnFocus } = useContext(TabsContext);
  return (
    <TabsPrimitive.List
      ref={ref}
      activateOnFocus={activateOnFocus}
      className={cx(
        styles.list,
        variant === "plain" && styles.listPlain,
        variant === "underline" && styles.listUnderline,
        variant === "pill" && styles.listPill,
        className,
      )}
      {...rest}
    >
      {children}
      {variant === "underline" ? (
        <TabsPrimitive.Indicator
          render={(props, state) => {
            const left = state.activeTabPosition?.left ?? 0;
            const width = state.activeTabSize?.width ?? 0;
            return (
              <span
                {...props}
                style={{
                  ...props.style,
                  transform: `translate3d(${left}px, 0, 0) scaleX(${width})`,
                  opacity: width > 0 ? 1 : 0,
                }}
              />
            );
          }}
          className={cx(styles.indicator, accentIndicator && styles.indicatorAccent)}
        />
      ) : null}
    </TabsPrimitive.List>
  );
}

function TabsTab({ ref, value, label, count, disabled = false, className, children, ...rest }: TabsTabProps) {
  const { variant } = useContext(TabsContext);
  const reserveLabel = label ?? (typeof children === "string" ? children : undefined);

  return (
    <TabsPrimitive.Tab
      ref={ref}
      value={value}
      disabled={disabled}
      data-label={variant === "plain" ? reserveLabel : undefined}
      className={cx(
        variant === "plain" && styles.tabPlain,
        variant === "underline" && styles.tabUnderline,
        variant === "pill" && styles.tabPill,
        className,
      )}
      {...rest}
    >
      <span>{children}</span>
      {count !== undefined ? <span className={styles.count}>{count}</span> : null}
    </TabsPrimitive.Tab>
  );
}

function TabsContent({ ref, value, keepMounted = false, className, children, ...rest }: TabsContentProps) {
  return (
    <TabsPrimitive.Panel
      ref={ref}
      value={value}
      keepMounted={keepMounted}
      className={cx(styles.panel, className)}
      {...rest}
    >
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
