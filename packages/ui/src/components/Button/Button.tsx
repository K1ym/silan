import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/cn.ts";
import { BaseButton } from "../../primitives/BaseButton.tsx";

const buttonVariants = cva(
  [
    "inline-flex items-center justify-center whitespace-nowrap shrink-0 font-medium select-none",
    "transition-[background-color,color,box-shadow] duration-150 cursor-pointer",
    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
    "disabled:cursor-not-allowed",
  ].join(" "),
  {
    variants: {
      variant: {
        primary:
          "bg-accent text-accent-fg hover:bg-accent-hover disabled:bg-recessed disabled:text-ink-muted disabled:hover:bg-recessed",
        solid:
          "bg-solid text-solid-fg hover:bg-solid-hover disabled:bg-recessed disabled:text-ink-muted disabled:hover:bg-recessed",
        secondary:
          "bg-surface text-ink hover:bg-surface-hover disabled:bg-recessed disabled:text-ink-muted disabled:hover:bg-recessed",
        ghost:
          "bg-transparent text-ink-secondary hover:bg-surface-hover hover:text-ink disabled:text-ink-muted disabled:hover:bg-transparent disabled:hover:text-ink-muted",
        danger:
          "bg-danger-surface text-danger hover:opacity-90 disabled:bg-recessed disabled:text-ink-muted disabled:hover:opacity-100",
      },
      size: {
        xs: "h-7 px-2 text-micro rounded-sm gap-1",
        sm: "h-8 px-3 text-caption rounded-control gap-1.5",
        md: "h-9 px-3.5 text-ui rounded-control gap-2",
        iconSm: "h-7 w-7 p-0 rounded-sm",
        icon: "h-8 w-8 p-0 rounded-sm",
      },
    },
    defaultVariants: {
      variant: "secondary",
      size: "sm",
    },
  },
);

export type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>["variant"]>;
export type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>["size"]>;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly active?: boolean;
  readonly children?: ReactNode;
}

export function Button({
  variant = "secondary",
  size = "sm",
  active = false,
  className,
  type = "button",
  disabled,
  style,
  children,
  ...rest
}: ButtonProps) {
  return (
    <BaseButton
      type={type}
      disabled={disabled}
      style={
        variant === "secondary" && !disabled
          ? { boxShadow: "var(--shadow-secondary-btn)", ...style }
          : style
      }
      className={cn(
        buttonVariants({ variant, size }),
        active && "bg-surface-active text-ink",
        className,
      )}
      {...rest}
    >
      {children}
    </BaseButton>
  );
}
