import { ChevronDown, GripVertical, PanelRightClose } from "lucide-react";
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, Ref } from "react";
import { useState } from "react";
import { cn } from "../../lib/utils.ts";
import { IconButton } from "../IconButton/IconButton.tsx";

export interface RightInspectorProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  open?: boolean;
  /** Optional desktop width CSS class; defaults to Craft-grade 300px (`w-[300px]`). */
  widthClassName?: string;
  children: ReactNode;
}

export function RightInspector({
  ref,
  open = true,
  widthClassName = "w-75",
  className,
  children,
  ...rest
}: RightInspectorProps) {
  if (!open) return null;

  return (
    <aside
      ref={ref}
      data-slot="right-inspector"
      aria-label={rest["aria-label"] ?? "右侧检查器"}
      className={cn(
        "flex h-full shrink-0 flex-col border-l border-border/80 bg-surface-app text-foreground",
        widthClassName,
        className,
      )}
      {...rest}
    >
      {children}
    </aside>
  );
}

export interface RightInspectorHeaderProps extends HTMLAttributes<HTMLDivElement> {
  onClose?: () => void;
  closeLabel?: string;
  children: ReactNode;
}

export function RightInspectorHeader({
  onClose,
  closeLabel = "收起右侧检查器",
  className,
  children,
  ...rest
}: RightInspectorHeaderProps) {
  return (
    <div
      data-slot="right-inspector-header"
      className={cn(
        "flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-4",
        className,
      )}
      {...rest}
    >
      <div className="min-w-0 flex-1">{children}</div>
      {onClose ? (
        <IconButton
          size="sm"
          variant="ghost"
          aria-label={closeLabel}
          onClick={onClose}
          className="shrink-0 text-muted-foreground hover:text-foreground"
        >
          <PanelRightClose className="size-4" />
        </IconButton>
      ) : null}
    </div>
  );
}

export interface RightInspectorTabItem<T extends string = string> {
  readonly id: T;
  readonly label: string;
}

export interface RightInspectorTabsProps<T extends string = string> {
  items: readonly RightInspectorTabItem<T>[];
  value: T;
  onValueChange: (value: T) => void;
  "aria-label"?: string;
  className?: string;
}

export function RightInspectorTabs<T extends string = string>({
  items,
  value,
  onValueChange,
  "aria-label": ariaLabel = "检查器页签",
  className,
}: RightInspectorTabsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      data-slot="right-inspector-tabs"
      className={cn("flex items-center gap-4", className)}
    >
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onValueChange(item.id)}
            className={cn(
              "relative cursor-pointer py-1.5 text-[13px] transition-colors outline-none focus-visible:text-foreground",
              active
                ? "font-semibold text-foreground"
                : "font-medium text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
            {active ? (
              <span
                aria-hidden="true"
                className="absolute inset-x-0 -bottom-[9px] h-[2px] rounded-full bg-brand"
              />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export function RightInspectorBody({
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="right-inspector-body"
      className={cn("flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4", className)}
      {...rest}
    >
      {children}
    </div>
  );
}

export interface RightInspectorSectionProps extends HTMLAttributes<HTMLElement> {
  title?: string;
  action?: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
  children: ReactNode;
}

export function RightInspectorSection({
  title,
  action,
  collapsible = false,
  defaultOpen = true,
  className,
  children,
  ...rest
}: RightInspectorSectionProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section
      data-slot="right-inspector-section"
      className={cn("flex flex-col gap-2", className)}
      {...rest}
    >
      {title ? (
        <div className="flex items-center justify-between gap-2 px-1">
          {collapsible ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
              className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium tracking-wider text-muted-foreground transition-colors hover:text-foreground"
            >
              <span>{title}</span>
              <ChevronDown
                className={cn(
                  "size-3.5 transition-transform duration-150",
                  !open && "-rotate-90",
                )}
              />
            </button>
          ) : (
            <span className="text-[11px] font-medium tracking-wider text-muted-foreground">
              {title}
            </span>
          )}
          {action}
        </div>
      ) : null}
      {(!collapsible || open) ? <div className="flex flex-col gap-1.5">{children}</div> : null}
    </section>
  );
}

export interface RightInspectorInsertCardProps
  extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: ReactNode;
  label: string;
  showHandle?: boolean;
}

export function RightInspectorInsertCard({
  icon,
  label,
  showHandle = true,
  className,
  ...rest
}: RightInspectorInsertCardProps) {
  return (
    <button
      type="button"
      data-slot="right-inspector-insert-card"
      className={cn(
        "group flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl bg-background px-3 py-2 text-left text-[13px] font-medium text-foreground shadow-sm transition-all hover:bg-card hover:shadow-md active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      {...rest}
    >
      <span className="inline-flex min-w-0 items-center gap-2.5">
        {icon ? (
          <span className="inline-flex size-5 shrink-0 items-center justify-center text-muted-foreground transition-colors group-hover:text-brand-text">
            {icon}
          </span>
        ) : null}
        <span className="truncate">{label}</span>
      </span>
      {showHandle ? (
        <GripVertical
          className="size-3.5 shrink-0 text-muted-foreground/45 transition-colors group-hover:text-muted-foreground"
          aria-hidden="true"
        />
      ) : null}
    </button>
  );
}

export interface RightInspectorRowProps extends HTMLAttributes<HTMLDivElement> {
  icon?: ReactNode;
  label: string;
  value?: ReactNode;
}

export function RightInspectorRow({
  icon,
  label,
  value,
  className,
  ...rest
}: RightInspectorRowProps) {
  return (
    <div
      data-slot="right-inspector-row"
      className={cn(
        "flex items-center justify-between gap-3 rounded-lg px-1.5 py-1.5 text-[13px]",
        className,
      )}
      {...rest}
    >
      <span className="inline-flex min-w-0 items-center gap-2 text-muted-foreground">
        {icon ? <span className="inline-flex shrink-0">{icon}</span> : null}
        <span className="truncate">{label}</span>
      </span>
      {value !== undefined ? (
        <span className="shrink-0 font-medium text-foreground">{value}</span>
      ) : null}
    </div>
  );
}

export interface RightInspectorActionProps
  extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: ReactNode;
  label: string;
  trailing?: ReactNode;
  tone?: "default" | "danger";
}

export function RightInspectorAction({
  icon,
  label,
  trailing,
  tone = "default",
  className,
  ...rest
}: RightInspectorActionProps) {
  return (
    <button
      type="button"
      data-slot="right-inspector-action"
      data-tone={tone}
      className={cn(
        "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
        tone === "danger"
          ? "text-destructive-foreground hover:bg-destructive/10"
          : "text-foreground hover:bg-accent",
        className,
      )}
      {...rest}
    >
      <span className="inline-flex min-w-0 items-center gap-2.5">
        {icon ? (
          <span
            className={cn(
              "inline-flex shrink-0",
              tone === "danger" ? "text-destructive-foreground" : "text-muted-foreground",
            )}
          >
            {icon}
          </span>
        ) : null}
        <span className="truncate">{label}</span>
      </span>
      {trailing ? <span className="shrink-0 text-xs text-muted-foreground">{trailing}</span> : null}
    </button>
  );
}

export interface RightInspectorStylePreviewProps extends HTMLAttributes<HTMLDivElement> {
  title?: string;
  subtitle?: string;
}

export function RightInspectorStylePreview({
  title = "纸面样式",
  subtitle = "冷润矿物底",
  className,
  ...rest
}: RightInspectorStylePreviewProps) {
  return (
    <div
      data-slot="right-inspector-style-preview"
      className={cn(
        "flex h-28 w-full items-center justify-center rounded-xl border border-border/70 bg-muted/80 p-3",
        className,
      )}
      {...rest}
    >
      <div className="flex h-full w-24 flex-col justify-between rounded-lg bg-background p-2.5 shadow-md">
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-semibold leading-tight text-foreground">{title}</span>
          <span className="text-[9px] text-muted-foreground">{subtitle}</span>
        </div>
        <div className="flex flex-col gap-1">
          <span className="h-1 w-full rounded-full bg-muted" />
          <span className="h-1 w-3/4 rounded-full bg-brand/45" />
        </div>
      </div>
    </div>
  );
}
