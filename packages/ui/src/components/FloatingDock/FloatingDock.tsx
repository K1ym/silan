import { X } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils.ts";

export interface FloatingDockAction {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly variant?: "default" | "destructive";
  readonly disabled?: boolean;
  readonly onClick: () => void;
}

export interface FloatingDockProps extends HTMLAttributes<HTMLDivElement> {
  count: number;
  countLabel?: (count: number) => string;
  actions: readonly FloatingDockAction[];
  onClear?: () => void;
  clearLabel?: string;
}

export function FloatingDock({
  count,
  countLabel = (n) => `已选 ${n} 项`,
  actions,
  onClear,
  clearLabel = "取消",
  className,
  ...rest
}: FloatingDockProps) {
  if (count <= 0) return null;

  return (
    <div
      role="toolbar"
      aria-label="批量操作栏"
      data-slot="floating-dock"
      className={cn(
        "inline-flex h-10 items-center gap-1 rounded-[12px] border border-border-strong bg-card px-2 text-card-foreground shadow-card-lifted",
        className,
      )}
      {...rest}
    >
      <span className="inline-flex h-6 items-center rounded-[6px] bg-fill-active px-2 text-xs font-medium tabular-nums text-foreground">
        {countLabel(count)}
      </span>
      <span aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          disabled={action.disabled}
          onClick={action.onClick}
          className={cn(
            "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45",
            action.variant === "destructive"
              ? "text-destructive-foreground hover:bg-destructive/10"
              : "text-foreground hover:bg-accent",
          )}
        >
          {action.icon ? <span className="inline-flex shrink-0">{action.icon}</span> : null}
          <span>{action.label}</span>
        </button>
      ))}
      {onClear ? (
        <>
          <span aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
          <button
            type="button"
            onClick={onClear}
            aria-label={clearLabel}
            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-3.5" aria-hidden="true" />
            <span>{clearLabel}</span>
          </button>
        </>
      ) : null}
    </div>
  );
}
