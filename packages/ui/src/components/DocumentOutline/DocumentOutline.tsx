import { FileText } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils.ts";

export interface OutlineHeading {
  readonly id: string;
  readonly label: string;
  readonly level: 1 | 2 | 3;
  readonly kind?: "heading" | "subpage";
  readonly meta?: string;
}

export interface DocumentOutlineProps extends Omit<HTMLAttributes<HTMLElement>, "onSelect"> {
  title?: string;
  items: readonly OutlineHeading[];
  activeId?: string;
  onSelect?: (id: string) => void;
  headerAction?: ReactNode;
}

const LEVEL_PADDING: Readonly<Record<1 | 2 | 3, string>> = {
  1: "pl-2",
  2: "pl-4.5",
  3: "pl-7",
};

export function DocumentOutline({
  title = "文档大纲",
  items,
  activeId,
  onSelect,
  headerAction,
  className,
  ...rest
}: DocumentOutlineProps) {
  return (
    <nav
      aria-label={title}
      data-slot="document-outline"
      className={cn("flex flex-col gap-1.5", className)}
      {...rest}
    >
      <div className="flex items-center justify-between gap-2 px-2 py-1">
        <span className="text-[11px] font-medium tracking-[0.02em] text-muted-foreground">
          {title}
        </span>
        {headerAction}
      </div>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {items.map((item) => {
          const isActive = item.id === activeId;
          const isSubpage = item.kind === "subpage";
          return (
            <li key={item.id}>
              <button
                type="button"
                aria-current={isActive ? "location" : undefined}
                onClick={() => onSelect?.(item.id)}
                className={cn(
                  "relative flex h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-[6px] pr-2 text-left text-[12.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  LEVEL_PADDING[item.level],
                  isActive
                    ? "bg-fill-active font-medium text-foreground"
                    : "font-normal text-muted-foreground hover:bg-accent/55 hover:text-foreground",
                )}
              >
                {isActive ? (
                  <span
                    aria-hidden="true"
                    className="absolute left-0.5 top-1.5 bottom-1.5 w-0.5 rounded-full bg-foreground/70"
                  />
                ) : null}
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  {isSubpage ? (
                    <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  ) : null}
                  <span className="truncate">{item.label}</span>
                </span>
                {item.meta ? (
                  <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground/75">
                    {item.meta}
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
