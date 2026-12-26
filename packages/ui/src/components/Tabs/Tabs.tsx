import type { HTMLAttributes, ReactNode, Ref } from "react";
import { createContext, useContext } from "react";
import { cn } from "../../lib/utils.ts";
import { TabsPrimitive } from "../../primitives/index.ts";

export type TabsVariant = "plain" | "underline" | "pill";

export interface TabsProps extends Omit<HTMLAttributes<HTMLDivElement>, "defaultValue"> {
  ref?: Ref<HTMLDivElement>;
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
        className={cn("flex flex-col gap-3", className)}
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
      className={cn(
        "relative inline-flex w-fit items-center",
        variant === "plain" && "gap-4",
        variant === "underline" && "gap-4 border-b border-border",
        variant === "pill" && "gap-1 rounded-lg bg-muted p-0.5",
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
          className={cn(
            "pointer-events-none absolute bottom-0 left-0 h-0.5 w-px origin-left transition-transform duration-150",
            accentIndicator ? "bg-brand" : "bg-foreground",
          )}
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
      className={cn(
        "inline-flex cursor-pointer items-center gap-1.5 text-sm font-medium outline-none transition-colors disabled:pointer-events-none disabled:opacity-50",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
        variant === "plain" && "py-1 text-muted-foreground hover:text-foreground data-active:text-foreground",
        variant === "underline" && "pb-2 pt-1 text-muted-foreground hover:text-foreground data-active:text-foreground",
        variant === "pill" &&
          "h-7 rounded-md px-2.5 text-xs text-muted-foreground hover:text-foreground data-active:bg-background data-active:text-foreground data-active:shadow-xs",
        className,
      )}
      {...rest}
    >
      <span>{children}</span>
      {count !== undefined ? (
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
          {count}
        </span>
      ) : null}
    </TabsPrimitive.Tab>
  );
}

function TabsContent({ ref, value, keepMounted = false, className, children, ...rest }: TabsContentProps) {
  return (
    <TabsPrimitive.Panel
      ref={ref}
      value={value}
      keepMounted={keepMounted}
      className={cn("outline-none", className)}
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
