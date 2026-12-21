import type { ReactNode } from "react";
import { Separator, type SeparatorProps } from "@base-ui/react/separator";
import { cn } from "../lib/cn";

export type DividerOrientation = "horizontal" | "vertical";
export type DividerLabelAlign = "center" | "start" | "end";

export interface DividerProps extends Omit<SeparatorProps, "className" | "orientation" | "children"> {
  orientation?: DividerOrientation;
  label?: ReactNode;
  labelAlign?: DividerLabelAlign;
  subtle?: boolean;
  decorative?: boolean;
  className?: string;
  labelClassName?: string;
}

/**
 * Calm architectural hairline divider wrapping `@base-ui/react/separator`.
 * Supports horizontal/vertical orientations, subtle hairlines, and restrained editorial labels.
 */
export function Divider({
  orientation = "horizontal",
  label,
  labelAlign = "center",
  subtle = false,
  decorative = false,
  className,
  labelClassName,
  ...props
}: DividerProps) {
  const lineTone = subtle ? "bg-line-soft" : "bg-line";
  const a11yProps = decorative ? { role: "none" as const, "aria-hidden": true as const } : {};

  if (orientation === "vertical") {
    return (
      <Separator
        orientation="vertical"
        data-silan-control="divider"
        data-subtle={subtle ? "true" : undefined}
        className={cn("inline-block min-h-4 w-px shrink-0 self-stretch", lineTone, className)}
        {...a11yProps}
        {...props}
      />
    );
  }

  if (label !== undefined && label !== null && label !== false) {
    return (
      <Separator
        orientation="horizontal"
        data-silan-control="divider"
        data-label-align={labelAlign}
        data-subtle={subtle ? "true" : undefined}
        className={cn("flex w-full items-center gap-3", className)}
        {...a11yProps}
        {...props}
      >
        {labelAlign !== "start" && (
          <span aria-hidden="true" className={cn("h-px min-w-4 flex-1", lineTone)} />
        )}
        <span
          className={cn(
            "shrink-0 select-none text-micro leading-ui tracking-caps text-ink-4",
            labelClassName,
          )}
        >
          {label}
        </span>
        {labelAlign !== "end" && (
          <span aria-hidden="true" className={cn("h-px min-w-4 flex-1", lineTone)} />
        )}
      </Separator>
    );
  }

  return (
    <Separator
      orientation="horizontal"
      data-silan-control="divider"
      data-subtle={subtle ? "true" : undefined}
      className={cn("h-px w-full shrink-0", lineTone, className)}
      {...a11yProps}
      {...props}
    />
  );
}
