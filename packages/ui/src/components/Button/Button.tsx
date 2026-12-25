import type { ButtonHTMLAttributes, KeyboardEvent, MouseEvent, ReactNode, Ref } from "react";
import { type ControlSize, cx } from "../../foundation/index.ts";
import { ButtonPrimitive } from "../../primitives/index.ts";
import styles from "./Button.module.css";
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

const VARIANT_CLASS: Readonly<Record<ButtonVariant, string>> = {
  primary: styles.primary,
  accent: styles.accent,
  secondary: styles.secondary,
  ghost: styles.ghost,
  danger: styles.danger,
  "danger-ghost": styles.dangerGhost,
};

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
      <Kbd aria-hidden="true">{shortcut}</Kbd>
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
      className={cx(
        styles.button,
        VARIANT_CLASS[variant],
        size === "sm" && styles.sm,
        size === "lg" && styles.lg,
        shape === "pill" && styles.pill,
        Boolean(leading) && styles.hasLead,
        Boolean(trailing) && styles.hasTrail,
        Boolean(shortcutNode) && styles.hasKbd,
        className,
      )}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      {...rest}
    >
      <span className={cx(styles.inner, loading && styles.innerHidden)}>
        {leading}
        {children}
        {trailing}
        {shortcutNode}
      </span>
      {loading ? (
        <span className={styles.loader} aria-live="polite">
          <span className={styles.loaderDot} aria-hidden="true" />
          {loadingLabel ? <span>{loadingLabel}</span> : null}
        </span>
      ) : null}
    </ButtonPrimitive>
  );
}
