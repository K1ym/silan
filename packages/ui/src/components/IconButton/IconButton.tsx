import type { ButtonHTMLAttributes, KeyboardEvent, MouseEvent, ReactNode, Ref } from "react";
import { type ControlSize } from "../../foundation/index.ts";
import { cn } from "../../lib/utils.ts";
import { ButtonPrimitive } from "../../primitives/index.ts";
import { buttonVariants } from "../coss/button.tsx";
import { Tooltip } from "../Tooltip/Tooltip.tsx";

export type IconButtonVariant = "ghost" | "secondary" | "primary" | "accent" | "danger-ghost";
export type IconButtonShape = "default" | "circle";

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label" | "type"> {
  ref?: Ref<HTMLButtonElement>;
  "aria-label": string;
  variant?: IconButtonVariant;
  size?: ControlSize;
  shape?: IconButtonShape;
  pressed?: boolean;
  accentToggle?: boolean;
  tooltip?: string;
  shortcut?: string;
  tooltipSide?: "top" | "bottom" | "left" | "right";
  type?: "button" | "submit" | "reset";
  children: ReactNode;
}

const VARIANT_MAP = {
  ghost: "ghost",
  secondary: "outline",
  primary: "default",
  accent: "accent",
  "danger-ghost": "destructive-outline",
} as const;

const SIZE_MAP = {
  sm: "icon-sm",
  md: "icon",
  lg: "icon-lg",
} as const;

export function IconButton({
  ref,
  "aria-label": ariaLabel,
  "aria-disabled": ariaDisabledProp,
  variant = "ghost",
  size = "md",
  shape = "default",
  pressed,
  accentToggle = false,
  tooltip,
  shortcut,
  tooltipSide = "top",
  type = "button",
  disabled = false,
  className,
  onClick,
  onKeyDown,
  children,
  ...rest
}: IconButtonProps) {
  const isAriaDisabled = ariaDisabledProp === true || ariaDisabledProp === "true";
  const isBlocked = disabled || isAriaDisabled;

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

  const buttonEl = (
    <ButtonPrimitive
      ref={ref}
      type={type}
      disabled={disabled}
      focusableWhenDisabled={isAriaDisabled}
      aria-label={ariaLabel}
      aria-disabled={isBlocked ? "true" : undefined}
      aria-pressed={pressed}
      data-size={size}
      data-variant={variant}
      className={cn(
        buttonVariants({
          variant: VARIANT_MAP[variant],
          size: SIZE_MAP[size],
        }),
        shape === "circle" && "rounded-full before:rounded-full",
        pressed && !accentToggle && "bg-accent text-foreground",
        pressed && accentToggle && "bg-brand-soft text-brand-text",
        isAriaDisabled && "opacity-55 cursor-not-allowed",
        className,
      )}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      {...rest}
    >
      {children}
    </ButtonPrimitive>
  );

  if (tooltip && !disabled) {
    return (
      <Tooltip content={tooltip} shortcut={shortcut} side={tooltipSide}>
        {buttonEl}
      </Tooltip>
    );
  }

  return buttonEl;
}
