import type { HTMLAttributes, ReactNode } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/cn.ts";
import { Icon, type IconName } from "../Icon/Icon.tsx";

const badgeVariants = cva(
  "inline-flex items-center font-medium rounded-pill whitespace-nowrap select-none shrink-0",
  {
    variants: {
      tone: {
        neutral: "bg-recessed text-ink-secondary",
        accent: "bg-accent-soft text-accent-text",
        confirm: "bg-confirm-surface text-confirm",
        success: "bg-success-surface text-success",
        danger: "bg-danger-surface text-danger",
      },
      size: {
        xs: "h-5 px-2 text-micro gap-1",
        sm: "h-6 px-2.5 text-micro gap-1.5",
      },
    },
    defaultVariants: {
      tone: "neutral",
      size: "sm",
    },
  },
);

const DOT_TONE_CLASS: Readonly<Record<BadgeTone, string>> = {
  neutral: "bg-ink-muted",
  accent: "bg-accent",
  confirm: "bg-confirm-dot",
  success: "bg-success-dot",
  danger: "bg-danger",
};

export type BadgeTone = NonNullable<VariantProps<typeof badgeVariants>["tone"]>;
export type BadgeSize = NonNullable<VariantProps<typeof badgeVariants>["size"]>;

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  readonly tone?: BadgeTone;
  readonly size?: BadgeSize;
  readonly dot?: boolean;
  readonly icon?: IconName;
  readonly children?: ReactNode;
}

export function Badge({
  tone = "neutral",
  size = "sm",
  dot = false,
  icon,
  className,
  children,
  ...rest
}: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ tone, size }), className)} {...rest}>
      {dot ? (
        <span
          aria-hidden="true"
          className={cn("size-1.5 rounded-pill shrink-0", DOT_TONE_CLASS[tone])}
        />
      ) : null}
      {icon ? <Icon name={icon} size={12} className="shrink-0" /> : null}
      {children}
    </span>
  );
}
