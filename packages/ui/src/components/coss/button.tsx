import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "../../lib/utils.ts";
import { Spinner } from "./spinner.tsx";

export const buttonVariants = cva(
  "relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-xl border font-medium text-base outline-none transition-[transform,box-shadow,background-color,border-color,color,opacity] duration-150 before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-lg)-1px)] pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-60 data-loading:select-none data-loading:text-transparent sm:text-[13.5px] [&_svg:not([class*='opacity-'])]:opacity-85 [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:-mx-0.5 [&_svg]:shrink-0",
  {
    defaultVariants: {
      size: "default",
      variant: "default",
    },
    variants: {
      size: {
        default: "h-9 px-3.5 sm:h-8.5",
        icon: "size-9 sm:size-8.5",
        "icon-lg": "size-10 sm:size-9.5",
        "icon-sm": "size-8 sm:size-7.5",
        "icon-xl":
          "size-11 sm:size-10 [&_svg:not([class*='size-'])]:size-5 sm:[&_svg:not([class*='size-'])]:size-4.5",
        "icon-xs":
          "size-7 rounded-lg before:rounded-[calc(var(--radius-md)-1px)] sm:size-6.5 not-in-data-[slot=input-group]:[&_svg:not([class*='size-'])]:size-4 sm:not-in-data-[slot=input-group]:[&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-10 px-4 sm:h-9.5",
        sm: "h-8 gap-1.5 rounded-[10px] px-3 text-[13px] sm:h-7.5",
        xl: "h-11 px-4.5 text-lg sm:h-10.5 sm:text-base [&_svg:not([class*='size-'])]:size-5 sm:[&_svg:not([class*='size-'])]:size-4.5",
        xs: "h-7 gap-1 rounded-lg px-2.5 text-xs before:rounded-[calc(var(--radius-md)-1px)] sm:h-6.5 sm:text-xs [&_svg:not([class*='size-'])]:size-4 sm:[&_svg:not([class*='size-'])]:size-3.5",
      },
      variant: {
        accent:
          "border-brand bg-accent-depth text-brand-foreground shadow-accent-button hover:bg-accent-depth-hover active:scale-[0.985] data-pressed:bg-accent-depth-hover *:data-[slot=button-loading-indicator]:text-brand-foreground [:disabled,:active,[data-pressed]]:shadow-none",
        default:
          "border-primary bg-keycap-primary text-primary-foreground shadow-accent-button hover:bg-keycap-primary-hover active:scale-[0.985] data-pressed:bg-keycap-primary-hover *:data-[slot=button-loading-indicator]:text-primary-foreground [:disabled,:active,[data-pressed]]:shadow-none",
        destructive:
          "border-destructive bg-destructive text-white shadow-keycap-primary hover:bg-destructive/90 active:scale-[0.985] data-pressed:bg-destructive/90 *:data-[slot=button-loading-indicator]:text-white [:disabled,:active,[data-pressed]]:shadow-none",
        "destructive-outline":
          "border-border-strong bg-card not-dark:bg-clip-padding text-destructive-foreground shadow-keycap-secondary hover:border-destructive/36 hover:bg-destructive/8 active:scale-[0.99] data-pressed:border-destructive/36 data-pressed:bg-destructive/8 *:data-[slot=button-loading-indicator]:text-foreground dark:bg-white/6 [:disabled,:active,[data-pressed]]:shadow-none",
        ghost:
          "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground data-pressed:bg-accent data-pressed:text-foreground *:data-[slot=button-loading-indicator]:text-foreground",
        link: "border-transparent text-brand-text underline-offset-4 hover:underline data-pressed:underline *:data-[slot=button-loading-indicator]:text-foreground",
        outline:
          "border-border-strong/75 bg-card not-dark:bg-clip-padding text-foreground shadow-keycap-secondary hover:border-border-strong hover:bg-surface-subtle active:scale-[0.99] data-pressed:bg-surface-subtle *:data-[slot=button-loading-indicator]:text-foreground dark:border-white/12 dark:bg-white/7 dark:data-pressed:bg-white/12 dark:hover:bg-white/11 [:disabled,:active,[data-pressed]]:shadow-none",
        secondary:
          "border-border/70 bg-secondary text-secondary-foreground shadow-keycap-secondary hover:bg-secondary/85 data-pressed:bg-secondary/85 *:data-[slot=button-loading-indicator]:text-secondary-foreground [:active,[data-pressed]]:bg-secondary/75",
      },
    },
  },
);

export interface ButtonProps extends useRender.ComponentProps<"button"> {
  variant?: VariantProps<typeof buttonVariants>["variant"];
  size?: VariantProps<typeof buttonVariants>["size"];
  loading?: boolean;
}

export function Button({
  className,
  variant,
  size,
  render,
  children,
  loading = false,
  disabled: disabledProp,
  ...props
}: ButtonProps): React.ReactElement {
  const isDisabled: boolean = Boolean(loading || disabledProp);
  const typeValue: React.ButtonHTMLAttributes<HTMLButtonElement>["type"] =
    render ? undefined : "button";

  const defaultProps = {
    children: (
      <>
        {children}
        {loading && (
          <Spinner
            className="pointer-events-none absolute"
            data-slot="button-loading-indicator"
          />
        )}
      </>
    ),
    className: cn(buttonVariants({ className, size, variant })),
    "aria-disabled": loading || undefined,
    "data-loading": loading ? "" : undefined,
    "data-slot": "button",
    disabled: isDisabled,
    type: typeValue,
  };

  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}
