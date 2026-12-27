import { ChevronRight, Search } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";
import { Fragment } from "react";
import { cn } from "../../lib/utils.ts";

export interface TopBarBreadcrumb {
  readonly id: string;
  readonly label: string;
  readonly onClick?: () => void;
}

export interface TopBarProps extends HTMLAttributes<HTMLElement> {
  left?: ReactNode;
  breadcrumbs?: readonly TopBarBreadcrumb[];
  center?: ReactNode;
  right?: ReactNode;
  searchPlaceholder?: string;
  searchShortcut?: string;
  onSearchClick?: () => void;
}

export interface PageHeaderProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  bordered?: boolean;
}

export function TopBar({
  left,
  breadcrumbs,
  center,
  right,
  searchPlaceholder = "快速打开文档或命令…",
  searchShortcut = "⌘K",
  onSearchClick,
  className,
  ...rest
}: TopBarProps) {
  return (
    <header
      data-slot="top-bar"
      className={cn(
        "flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border/80 bg-background px-3.5",
        className,
      )}
      {...rest}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {left}
        {breadcrumbs && breadcrumbs.length > 0 ? (
          <nav aria-label="当前位置" className="flex min-w-0 items-center gap-1 text-[13px]">
            {breadcrumbs.map((crumb, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              return (
                <Fragment key={crumb.id}>
                  {idx > 0 ? (
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />
                  ) : null}
                  {crumb.onClick && !isLast ? (
                    <button
                      type="button"
                      onClick={crumb.onClick}
                      className="cursor-pointer truncate rounded-[5px] px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
                    >
                      {crumb.label}
                    </button>
                  ) : (
                    <span
                      aria-current={isLast ? "page" : undefined}
                      className={cn(
                        "truncate px-1",
                        isLast && crumb.label.length <= 6 && "shrink-0",
                        isLast ? "font-medium text-foreground" : "text-muted-foreground",
                      )}
                    >
                      {crumb.label}
                    </span>
                  )}
                </Fragment>
              );
            })}
          </nav>
        ) : null}
      </div>

      {center ? (
        <div className="flex shrink-0 items-center justify-center">{center}</div>
      ) : onSearchClick ? (
        <button
          type="button"
          onClick={onSearchClick}
          data-slot="top-bar-search"
          className="inline-flex h-8 w-64 max-w-full cursor-pointer items-center justify-between gap-2 rounded-control border border-border/80 bg-surface-subtle/65 px-2.5 text-xs text-muted-foreground transition-colors hover:border-border-strong hover:bg-surface-subtle hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <Search className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{searchPlaceholder}</span>
          </span>
          {searchShortcut ? (
            <kbd className="shrink-0 rounded-md border border-border/75 bg-card px-1.5 py-0.5 font-mono text-[11px] leading-none text-muted-foreground">
              {searchShortcut}
            </kbd>
          ) : null}
        </button>
      ) : null}

      <div className="flex shrink-0 items-center justify-end gap-1.5 lg:min-w-0 lg:flex-1">{right}</div>
    </header>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  bordered = false,
  className,
  ...rest
}: PageHeaderProps) {
  return (
    <div
      data-slot="page-header"
      className={cn(
        "flex flex-wrap items-end justify-between gap-4",
        bordered && "border-b border-border/80 pb-4",
        className,
      )}
      {...rest}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {eyebrow ? (
          <div className="text-xs font-medium text-muted-foreground">{eyebrow}</div>
        ) : null}
        <h1 className="m-0 text-[22px] font-semibold leading-tight tracking-[-0.02em] text-foreground">
          {title}
        </h1>
        {description ? (
          <p className="m-0 max-w-2xl text-[13.5px] leading-relaxed text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  );
}
