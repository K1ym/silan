import type { HTMLAttributes, ReactNode, Ref } from "react";
import { type SemanticTone, cx } from "../../foundation/index.ts";
import styles from "./Badge.module.css";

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

const TONE_CLASS: Readonly<Record<SemanticTone, string>> = {
  neutral: styles.neutral,
  accent: styles.accent,
  success: styles.success,
  warning: styles.warning,
  danger: styles.danger,
};

export function Badge({
  ref,
  variant = "plain",
  tone = "neutral",
  size = "sm",
  radius = "pill",
  leading,
  trailing,
  className,
  children,
  ...rest
}: BadgeProps) {
  return (
    <span
      ref={ref}
      data-variant={variant}
      data-tone={tone}
      className={cx(
        variant === "plain" && styles.plain,
        variant === "soft" && styles.soft,
        variant === "outline" && styles.outline,
        TONE_CLASS[tone],
        size === "sm" && variant === "plain" && styles.sm,
        size === "md" && variant !== "plain" && styles.md,
        radius === "tag" && styles.tag,
        className,
      )}
      {...rest}
    >
      {leading}
      <span>{children}</span>
      {trailing}
    </span>
  );
}
