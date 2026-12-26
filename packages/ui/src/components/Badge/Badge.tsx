import type { HTMLAttributes, ReactNode, Ref } from "react";
import { type SemanticTone } from "../../foundation/index.ts";
import { cn } from "../../lib/utils.ts";
import { badgeVariants } from "../coss/badge.tsx";

export type BadgeVariant = "plain" | "soft" | "outline";
export type BadgeSize = "sm" | "md";
export type BadgeRadius = "pill" | "tag";

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  ref?: Ref<HTMLSpanElement>;
  /** Preferred default is "plain" (pure-text semantic eyebrow, zero traffic-light pill). */
  variant?: BadgeVariant;
  tone?: SemanticTone;
  size?: BadgeSize;
  radius?: BadgeRadius;
  leading?: ReactNode;
  trailing?: ReactNode;
  children: ReactNode;
}

const PLAIN_TONE_CLASS: Readonly<Record<SemanticTone, string>> = {
  neutral: "text-muted-foreground",
  accent: "text-brand-text",
  success: "text-success-foreground",
  warning: "text-warning-foreground",
  danger: "text-destructive-foreground",
};

const SOFT_VARIANT_MAP = {
  neutral: "secondary",
  accent: "info",
  success: "success",
  warning: "warning",
  danger: "error",
} as const;

export function Badge({
  ref,
  variant = "plain",
  tone = "neutral",
  size = "sm",
  radius = "tag",
  leading,
  trailing,
  className,
  children,
  ...rest
}: BadgeProps) {
  const visualClass =
    variant === "plain"
      ? cn(
          "inline-flex items-center gap-1.5 font-medium whitespace-nowrap",
          size === "sm" ? "text-xs" : "text-[13px]",
          PLAIN_TONE_CLASS[tone],
        )
      : variant === "outline"
        ? cn(
            badgeVariants({ variant: "outline", size: size === "md" ? "lg" : "default" }),
            radius === "pill" ? "rounded-full px-2" : "rounded-[5px] px-1.5",
            PLAIN_TONE_CLASS[tone],
          )
        : cn(
            badgeVariants({ variant: SOFT_VARIANT_MAP[tone], size: size === "md" ? "lg" : "default" }),
            radius === "pill" ? "rounded-full px-2" : "rounded-[5px] px-1.5",
          );

  return (
    <span
      ref={ref}
      data-slot="badge"
      data-variant={variant}
      data-tone={tone}
      className={cn(visualClass, className)}
      {...rest}
    >
      {leading}
      <span>{children}</span>
      {trailing}
    </span>
  );
}
