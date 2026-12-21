import { Fragment, type HTMLAttributes, type OlHTMLAttributes, type ReactNode } from "react";
import { CaretRight } from "../icons";
import { cn } from "../lib/cn";

export interface BreadcrumbItem {
  id?: string;
  label: ReactNode;
  href?: string;
  onClick?: () => void;
  icon?: ReactNode;
  disabled?: boolean;
  title?: string;
}

export interface BreadcrumbProps extends Omit<HTMLAttributes<HTMLElement>, "children"> {
  items?: readonly BreadcrumbItem[];
  children?: ReactNode;
  separator?: ReactNode;
  ariaLabel?: string;
  maxItemWidthClassName?: string;
  listClassName?: string;
}

export interface BreadcrumbListProps extends OlHTMLAttributes<HTMLOListElement> {
  className?: string;
}

export interface BreadcrumbSeparatorProps extends HTMLAttributes<HTMLLIElement> {
  children?: ReactNode;
  className?: string;
}

export function BreadcrumbList({ className, children, ...props }: BreadcrumbListProps) {
  return (
    <ol
      data-silan-control="breadcrumb-list"
      className={cn("flex flex-wrap items-center gap-1 text-ui leading-ui", className)}
      {...props}
    >
      {children}
    </ol>
  );
}

export function BreadcrumbSeparator({
  children,
  className,
  ...props
}: BreadcrumbSeparatorProps) {
  return (
    <li
      role="presentation"
      aria-hidden="true"
      data-silan-control="breadcrumb-separator"
      className={cn("inline-flex shrink-0 select-none items-center text-ink-4", className)}
      {...props}
    >
      {children ?? <CaretRight size={11.5} />}
    </li>
  );
}

/**
 * Accessible porcelain Breadcrumb trail with `CaretRight` separators, `aria-current="page"`,
 * graceful `max-w-[180px]` truncation, and optional `href` / `onClick` segments.
 */
export function Breadcrumb({
  items,
  children,
  separator,
  ariaLabel = "面包屑导航",
  maxItemWidthClassName,
  className,
  listClassName,
  ...props
}: BreadcrumbProps) {
  if (items && items.length === 0 && !children) return null;

  const interactiveClass = cn(
    "inline-flex min-w-0 items-center gap-1.5 rounded-control px-1 py-0.5 text-ink-3 outline-none transition-colors duration-fast",
    "hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring-accent",
  );
  const labelWidthClass = cn("max-w-[180px] truncate", maxItemWidthClassName);

  return (
    <nav
      aria-label={ariaLabel}
      data-silan-control="breadcrumb"
      className={cn("min-w-0", className)}
      {...props}
    >
      {items ? (
        <BreadcrumbList className={listClassName}>
          {items.map((item, idx) => {
            const isLast = idx === items.length - 1;
            const titleAttr = item.title ?? (typeof item.label === "string" ? item.label : undefined);
            const iconNode = item.icon ? (
              <span aria-hidden="true" className="inline-flex shrink-0 items-center text-ink-3">
                {item.icon}
              </span>
            ) : null;

            return (
              <Fragment key={item.id ?? `${idx}`}>
                <li className="inline-flex min-w-0 items-center">
                  {isLast ? (
                    <span
                      aria-current="page"
                      title={titleAttr}
                      className="inline-flex min-w-0 items-center gap-1.5 px-1 py-0.5 font-medium text-ink"
                    >
                      {iconNode}
                      <span className={labelWidthClass}>{item.label}</span>
                    </span>
                  ) : item.href && !item.disabled ? (
                    <a
                      href={item.href}
                      title={titleAttr}
                      onClick={item.onClick}
                      className={interactiveClass}
                    >
                      {iconNode}
                      <span className={labelWidthClass}>{item.label}</span>
                    </a>
                  ) : item.onClick ? (
                    <button
                      type="button"
                      title={titleAttr}
                      disabled={item.disabled}
                      onClick={item.onClick}
                      className={cn(
                        interactiveClass,
                        "cursor-pointer disabled:pointer-events-none disabled:opacity-45",
                      )}
                    >
                      {iconNode}
                      <span className={labelWidthClass}>{item.label}</span>
                    </button>
                  ) : (
                    <span
                      title={titleAttr}
                      className={cn(
                        "inline-flex min-w-0 items-center gap-1.5 px-1 py-0.5 text-ink-3",
                        item.disabled && "opacity-45",
                      )}
                    >
                      {iconNode}
                      <span className={labelWidthClass}>{item.label}</span>
                    </span>
                  )}
                </li>
                {!isLast && <BreadcrumbSeparator>{separator}</BreadcrumbSeparator>}
              </Fragment>
            );
          })}
        </BreadcrumbList>
      ) : (
        children
      )}
    </nav>
  );
}
