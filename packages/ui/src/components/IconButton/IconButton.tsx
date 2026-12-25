import type { ButtonHTMLAttributes, KeyboardEvent, MouseEvent, ReactNode, Ref } from "react";
import { type ControlSize, cx } from "../../foundation/index.ts";
import { ButtonPrimitive } from "../../primitives/index.ts";
import { Tooltip } from "../Tooltip/Tooltip.tsx";
import styles from "./IconButton.module.css";

export type IconButtonVariant = "ghost" | "secondary" | "primary" | "accent" | "danger-ghost";
export type IconButtonShape = "default" | "circle";

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label" | "type"> {
  ref?: Ref<HTMLButtonElement>;
  /** Required accessible name for icon-only triggers (actions-inputs.md §2.3). */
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

const VARIANT_MAP: Readonly<Record<IconButtonVariant, string>> = {
  ghost: styles.ghost,
  secondary: styles.secondary,
  primary: styles.primary,
  accent: styles.accent,
  "danger-ghost": styles.dangerGhost,
};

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
      className={cx(
        styles.iconBtn,
        VARIANT_MAP[variant],
        size === "sm" && styles.sm,
        size === "lg" && styles.lg,
        shape === "circle" && styles.circle,
        accentToggle && styles.accentToggle,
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
