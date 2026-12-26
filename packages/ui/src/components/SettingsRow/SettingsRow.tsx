import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils.ts";

export interface SettingsRowProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  control: ReactNode;
}

export function SettingsRow({
  icon,
  title,
  description,
  control,
  className,
  ...rest
}: SettingsRowProps) {
  return (
    <div
      data-slot="settings-row"
      className={cn(
        "flex flex-wrap items-center justify-between gap-4 py-3 first:pt-0 last:pb-0",
        className,
      )}
      {...rest}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        {icon ? (
          <span className="mt-0.5 inline-flex shrink-0 text-muted-foreground" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-[13.5px] font-medium leading-snug text-foreground">{title}</span>
          {description ? (
            <span className="text-xs leading-relaxed text-muted-foreground">{description}</span>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">{control}</div>
    </div>
  );
}

export interface PropertyItem {
  readonly id: string;
  readonly label: ReactNode;
  readonly value: ReactNode;
  readonly icon?: ReactNode;
  readonly mono?: boolean;
}

export interface PropertyListProps extends HTMLAttributes<HTMLDListElement> {
  items: readonly PropertyItem[];
  dense?: boolean;
}

export function PropertyList({
  items,
  dense = false,
  className,
  ...rest
}: PropertyListProps) {
  return (
    <dl
      data-slot="property-list"
      className={cn("m-0 flex flex-col divide-y divide-border/60", className)}
      {...rest}
    >
      {items.map((item) => (
        <div
          key={item.id}
          className={cn(
            "flex items-center justify-between gap-4",
            dense ? "py-2 text-xs" : "py-2.5 text-[13px]",
          )}
        >
          <dt className="inline-flex min-w-0 items-center gap-2 font-normal text-muted-foreground">
            {item.icon ? <span className="inline-flex shrink-0">{item.icon}</span> : null}
            <span className="truncate">{item.label}</span>
          </dt>
          <dd
            className={cn(
              "m-0 shrink-0 font-medium text-foreground",
              item.mono && "font-mono text-xs tabular-nums",
            )}
          >
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
