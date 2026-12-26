import type { ButtonHTMLAttributes, KeyboardEvent, MouseEvent, ReactNode, Ref } from "react";
import { type ControlSize } from "../../foundation/index.ts";
import { cn } from "../../lib/utils.ts";
import { ButtonPrimitive } from "../../primitives/index.ts";
import { buttonVariants } from "../coss/button.tsx";
import { Spinner } from "../coss/spinner.tsx";
import { Kbd } from "./Kbd.tsx";

export type ButtonVariant = "primary" | "accent" | "secondary" | "ghost" | "danger" | "danger-ghost";
export type ButtonShape = "default" | "pill";

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  ref?: Ref<HTMLButtonElement>;
  variant?: ButtonVariant;
  size?: ControlSize;
  shape?: ButtonShape;
  leading?: ReactNode;
  trailing?: ReactNode;
  shortcut?: ReactNode;
  loading?: boolean;
  loadingLabel?: string;
  type?: "button" | "submit" | "reset";
  children?: ReactNode;
}

const COSS_VARIANT_MAP = {
  primary: "default",
  accent: "accent",
  secondary: "outline",
  ghost: "ghost",
  danger: "destructive",
  "danger-ghost": "destructive-outline",
} as const;

const COSS_SIZE_MAP = {
  sm: "sm",
  md: "default",
  lg: "lg",
} as const;

export function Button({
  ref,
  variant = "secondary",
  size = "md",
  shape = "default",
  leading,
  trailing,
  shortcut,
  loading = false,
  loadingLabel,
  disabled = false,
  "aria-disabled": ariaDisabledProp,
  type = "button",
  className,
  onClick,
  onKeyDown,
  children,
  ...rest
}: ButtonProps) {
  const isAriaDisabled = ariaDisabledProp === true || ariaDisabledProp === "true";
  const isBlocked = disabled || loading || isAriaDisabled;

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (isBlocked) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onClick?.(event);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (isBlocked && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onKeyDown?.(event);
  };

  const shortcutNode =
    shortcut === undefined || shortcut === null ? null : typeof shortcut === "string" ? (
      <Kbd
        aria-hidden="true"
        className={cn(
          "ml-0.5 text-[11px]",
          (variant === "primary" || variant === "accent" || variant === "danger") &&
            "bg-white/15 text-current border-transparent",
        )}
      >
        {shortcut}
      </Kbd>
    ) : (
      shortcut
    );

  return (
    <ButtonPrimitive
      ref={ref}
      type={type}
      disabled={disabled}
      focusableWhenDisabled={loading || isAriaDisabled}
      aria-busy={loading || undefined}
      aria-disabled={isBlocked ? "true" : undefined}
      data-loading={loading ? "true" : undefined}
      data-variant={variant}
      data-size={size}
      data-shape={shape}
      className={cn(
        buttonVariants({
          variant: COSS_VARIANT_MAP[variant],
          size: COSS_SIZE_MAP[size],
        }),
        shape === "pill" && "rounded-full before:rounded-full",
        isAriaDisabled && "opacity-55 cursor-not-allowed",
        className,
      )}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      {...rest}
    >
      <span className={cn("inline-flex items-center gap-1.5", loading && "invisible")}>
        {leading}
        {children}
        {trailing}
        {shortcutNode}
      </span>
      {loading ? (
        <span
          className="pointer-events-none absolute inset-0 inline-flex items-center justify-center gap-1.5 text-current"
          aria-live="polite"
        >
          <Spinner className="size-3.5" aria-hidden="true" />
          {loadingLabel ? <span className="truncate text-xs">{loadingLabel}</span> : null}
        </span>
      ) : null}
    </ButtonPrimitive>
  );
}
