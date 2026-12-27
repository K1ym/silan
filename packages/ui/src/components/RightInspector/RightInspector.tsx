import { ChevronDown, GripVertical, PanelRightClose } from "lucide-react";
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, Ref } from "react";
import { useState } from "react";
import { cn } from "../../lib/utils.ts";
import { IconButton } from "../IconButton/IconButton.tsx";

export type RightInspectorVariant = "docked" | "floating";

export interface RightInspectorProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  open?: boolean;
  /** "docked" renders flush border-l panel; "floating" renders Route A C3 frosted island. */
  variant?: RightInspectorVariant;
  /** Optional desktop width CSS class; defaults to Craft-grade 280px–300px (`w-72`). */
  widthClassName?: string;
  children: ReactNode;
}

export function RightInspector({
  ref,
  open = true,
  variant = "docked",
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
      data-variant={variant}
      aria-label={rest["aria-label"] ?? "右侧检查器"}
      className={cn(
        "flex shrink-0 flex-col text-foreground",
        variant === "floating"
          ? "silan-liquid-glass rounded-2xl"
          : "h-full border-l border-border/60 bg-surface-app",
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
      className={cn("flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3.5", className)}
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
  variant?: "plain" | "segmented";
  "aria-label"?: string;
  className?: string;
}

export function RightInspectorTabs<T extends string = string>({
  items,
  value,
  onValueChange,
  variant = "plain",
  "aria-label": ariaLabel = "检查器页签",
  className,
}: RightInspectorTabsProps<T>) {
  if (variant === "segmented") {
    return (
      <div
        role="tablist"
        aria-label={ariaLabel}
        data-slot="right-inspector-tabs"
        data-variant="segmented"
        className={cn(
          "grid w-full grid-cols-2 items-center gap-1 rounded-xl bg-[var(--color-seg-track)] p-1",
          className,
        )}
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
                "flex h-7 cursor-pointer items-center justify-center rounded-lg px-2.5 text-xs transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active
                  ? "silan-liquid-active-pill font-semibold text-foreground"
                  : "font-medium text-muted-foreground hover:text-foreground",
              )}
            >
              {item.label}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      data-slot="right-inspector-tabs"
      data-variant="plain"
      className={cn("flex items-center gap-3.5", className)}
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
              "cursor-pointer py-1 text-[13px] transition-colors outline-none focus-visible:text-foreground",
              active
                ? "font-medium text-foreground"
                : "font-normal text-muted-foreground/75 hover:text-foreground",
            )}
          >
            {item.label}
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
      className={cn("flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3.5 py-3.5", className)}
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
            <span className="text-[11px] font-medium tracking-wide text-muted-foreground/80">
              {title}
            </span>
          )}
          {action}
        </div>
      ) : null}
      {(!collapsible || open) ? <div className="flex flex-col gap-1">{children}</div> : null}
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
        "group flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-[8px] border border-border/55 bg-background px-2.5 text-left text-[13px] font-normal text-foreground shadow-insert-card transition-colors hover:border-border active:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:bg-card",
        className,
      )}
      {...rest}
    >
      <span className="inline-flex min-w-0 items-center gap-2">
        {icon ? (
          <span className="inline-flex size-4 shrink-0 items-center justify-center text-foreground/75 transition-colors group-hover:text-foreground">
            {icon}
          </span>
        ) : null}
        <span className="truncate">{label}</span>
      </span>
      {showHandle ? (
        <GripVertical
          className="size-3.5 shrink-0 text-foreground opacity-25 transition-opacity group-hover:opacity-60"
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
  backdropClassName?: string;
}

export function RightInspectorStylePreview({
  title = "纸面样式",
  subtitle = "无衬线 · 晨雾底",
  backdropClassName = "silan-paper-backdrop-mist",
  className,
  ...rest
}: RightInspectorStylePreviewProps) {
  return (
    <div
      data-slot="right-inspector-style-preview"
      className={cn(
        "flex h-28 w-full items-center justify-center rounded-xl border border-border/70 p-3",
        backdropClassName,
        className,
      )}
      {...rest}
    >
      <div className="flex h-full w-32 flex-col justify-between rounded-lg bg-background p-2.5 shadow-sm dark:border dark:border-white/8 dark:bg-card">
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-semibold leading-tight text-foreground">{title}</span>
          <span className="text-[11px] text-muted-foreground">{subtitle}</span>
        </div>
        <div className="flex flex-col gap-1">
          <span className="h-1 w-full rounded-full bg-muted" />
          <span className="h-1 w-3/4 rounded-full bg-foreground/20" />
        </div>
      </div>
    </div>
  );
}

export interface InspectorBackdropOption {
  readonly id: string;
  readonly label: string;
  readonly swatchClassName: string;
}

export interface RightInspectorBackdropPickerProps {
  options?: readonly InspectorBackdropOption[];
  value: string;
  onValueChange: (id: string) => void;
  "aria-label"?: string;
  className?: string;
}

export const DEFAULT_INSPECTOR_BACKDROPS: readonly InspectorBackdropOption[] = [
  { id: "pearl", label: "珠光纯白", swatchClassName: "bg-card" },
  { id: "warm", label: "温润宣纸", swatchClassName: "silan-paper-backdrop-warm" },
  { id: "mist", label: "晨雾微灰", swatchClassName: "silan-paper-backdrop-mist" },
  { id: "sage", label: "草木浅青", swatchClassName: "silan-cover-sage" },
];

export function RightInspectorBackdropPicker({
  options = DEFAULT_INSPECTOR_BACKDROPS,
  value,
  onValueChange,
  "aria-label": ariaLabel = "选择底纸色调",
  className,
}: RightInspectorBackdropPickerProps) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      data-slot="right-inspector-backdrop-picker"
      className={cn("flex items-center gap-3 px-1 py-0.5", className)}
    >
      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={opt.label}
            title={opt.label}
            onClick={() => onValueChange(opt.id)}
            className={cn(
              "relative flex size-8 cursor-pointer items-center justify-center rounded-full border transition-transform outline-none focus-visible:ring-2 focus-visible:ring-ring",
              opt.swatchClassName,
              active
                ? "scale-105 border-brand ring-2 ring-brand ring-offset-2 ring-offset-background"
                : "border-border-strong/75 hover:scale-105",
            )}
          />
        );
      })}
    </div>
  );
}

export type InspectorTypographyId = "sans" | "serif" | "mono";

export interface InspectorTypographyOption {
  readonly id: InspectorTypographyId;
  readonly label: string;
  readonly sampleFontClassName: string;
}

export interface RightInspectorTypographyPickerProps {
  options?: readonly InspectorTypographyOption[];
  value: InspectorTypographyId;
  onValueChange: (id: InspectorTypographyId) => void;
  "aria-label"?: string;
  className?: string;
}

export const DEFAULT_INSPECTOR_TYPOGRAPHY: readonly InspectorTypographyOption[] = [
  { id: "sans", label: "无衬线", sampleFontClassName: "font-sans" },
  { id: "serif", label: "书刊衬线", sampleFontClassName: "font-serif" },
  { id: "mono", label: "等宽", sampleFontClassName: "font-mono" },
];

export function RightInspectorTypographyPicker({
  options = DEFAULT_INSPECTOR_TYPOGRAPHY,
  value,
  onValueChange,
  "aria-label": ariaLabel = "选择正文字体",
  className,
}: RightInspectorTypographyPickerProps) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      data-slot="right-inspector-typography-picker"
      className={cn("grid grid-cols-3 gap-2", className)}
    >
      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onValueChange(opt.id)}
            className={cn(
              "flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "border-brand bg-brand-soft/75 text-foreground shadow-xs"
                : "border-border/80 bg-card/80 text-muted-foreground hover:border-border-strong hover:text-foreground",
            )}
          >
            <span className={cn("text-base font-semibold leading-none text-foreground", opt.sampleFontClassName)}>
              Aa
            </span>
            <span className="text-[11px] font-medium leading-tight">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export interface InspectorOutlineNode {
  readonly id: string;
  readonly label: string;
  readonly level?: 1 | 2 | 3;
}

export interface RightInspectorOutlineProps {
  items: readonly InspectorOutlineNode[];
  activeId?: string;
  onSelect?: (id: string) => void;
  className?: string;
}

export function RightInspectorOutline({
  items,
  activeId,
  onSelect,
  className,
}: RightInspectorOutlineProps) {
  return (
    <nav
      aria-label="章节大纲"
      data-slot="right-inspector-outline"
      className={cn("relative flex flex-col pl-3", className)}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-2 bottom-2 left-1.5 w-px bg-border-strong/75"
      />
      {items.map((item) => {
        const active = item.id === activeId;
        return (
          <button
            key={item.id}
            type="button"
            aria-current={active ? "location" : undefined}
            onClick={() => onSelect?.(item.id)}
            className={cn(
              "relative flex min-h-8 w-full cursor-pointer items-center rounded-lg py-1.5 pr-2 text-left text-[13px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              item.level === 3 ? "pl-5" : item.level === 2 ? "pl-3.5" : "pl-2.5",
              active
                ? "font-semibold text-foreground"
                : "font-normal text-muted-foreground hover:text-foreground",
            )}
          >
            {active ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -left-[9px] size-2 rounded-full bg-brand ring-2 ring-background"
              />
            ) : null}
            <span className="truncate">{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
