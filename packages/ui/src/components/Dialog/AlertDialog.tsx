import type { HTMLAttributes, KeyboardEvent, ReactElement, ReactNode, Ref, RefObject } from "react";
import { createContext, useContext, useRef } from "react";
import { cx } from "../../foundation/index.ts";
import { AlertDialogPrimitive } from "../../primitives/index.ts";
import { Icon } from "../Icon/Icon.tsx";
import styles from "./Dialog.module.css";

interface AlertDialogCtx {
  safeCancelRef: RefObject<HTMLButtonElement | null>;
}

const AlertDialogContext = createContext<AlertDialogCtx | null>(null);

export interface AlertDialogProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export interface AlertDialogTriggerProps extends HTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  render?: ReactElement;
  children?: ReactNode;
}

export interface AlertDialogContentProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  finalFocus?: boolean | RefObject<HTMLElement | null>;
  children: ReactNode;
}

export interface AlertDialogEyebrowProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  tone?: "danger" | "warning" | "neutral";
  leading?: ReactNode;
  children: ReactNode;
}

export interface AlertDialogFooterProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  split?: boolean;
  children: ReactNode;
}

function AlertDialogRoot({ open, defaultOpen, onOpenChange, children }: AlertDialogProps) {
  const safeCancelRef = useRef<HTMLButtonElement | null>(null);
  return (
    <AlertDialogContext.Provider value={{ safeCancelRef }}>
      <AlertDialogPrimitive.Root
        open={open}
        defaultOpen={defaultOpen}
        onOpenChange={(next) => onOpenChange?.(next)}
      >
        {children}
      </AlertDialogPrimitive.Root>
    </AlertDialogContext.Provider>
  );
}

function AlertDialogTrigger({ ref, render, className, children, ...rest }: AlertDialogTriggerProps) {
  return (
    <AlertDialogPrimitive.Trigger ref={ref} render={render} className={className} {...rest}>
      {children}
    </AlertDialogPrimitive.Trigger>
  );
}

function AlertDialogPortal({ children }: { children: ReactNode }) {
  return <AlertDialogPrimitive.Portal>{children}</AlertDialogPrimitive.Portal>;
}

function AlertDialogBackdrop({ ref, className, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> }) {
  return <AlertDialogPrimitive.Backdrop ref={ref} className={cx(styles.backdrop, className)} {...rest} />;
}

function AlertDialogContent({ ref, finalFocus, className, onKeyDown, children, ...rest }: AlertDialogContentProps) {
  const ctx = useContext(AlertDialogContext);

  // Prevent accidental Enter key from firing a destructive red action unless explicitly focused on it.
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter") {
      const target = event.target as HTMLElement | null;
      if (!target || target.tagName !== "BUTTON") {
        event.preventDefault();
      }
    }
    onKeyDown?.(event);
  };

  return (
    <>
      <AlertDialogBackdrop />
      <AlertDialogPrimitive.Viewport className={styles.viewport}>
        <AlertDialogPrimitive.Popup
          ref={ref}
          initialFocus={ctx?.safeCancelRef}
          finalFocus={finalFocus}
          onKeyDown={handleKeyDown}
          className={cx(styles.popup, styles.alertPopup, className)}
          {...rest}
        >
          {children}
        </AlertDialogPrimitive.Popup>
      </AlertDialogPrimitive.Viewport>
    </>
  );
}

function AlertDialogEyebrow({
  ref,
  tone = "danger",
  leading,
  className,
  children,
  ...rest
}: AlertDialogEyebrowProps) {
  const defaultIcon =
    tone === "danger" ? (
      <Icon name="alert-triangle" size="xs" />
    ) : tone === "warning" ? (
      <Icon name="alert-circle" size="xs" />
    ) : null;

  return (
    <div
      ref={ref}
      data-tone={tone}
      className={cx(
        styles.eyebrow,
        tone === "danger" && styles.eyebrowDanger,
        tone === "warning" && styles.eyebrowWarning,
        tone === "neutral" && styles.eyebrowNeutral,
        className,
      )}
      {...rest}
    >
      {leading ?? defaultIcon}
      <span>{children}</span>
    </div>
  );
}

function AlertDialogTitle({ ref, className, children, ...rest }: HTMLAttributes<HTMLHeadingElement> & { ref?: Ref<HTMLHeadingElement>; children: ReactNode }) {
  return (
    <AlertDialogPrimitive.Title ref={ref} className={cx(styles.title, className)} {...rest}>
      {children}
    </AlertDialogPrimitive.Title>
  );
}

function AlertDialogDescription({ ref, className, children, ...rest }: HTMLAttributes<HTMLParagraphElement> & { ref?: Ref<HTMLParagraphElement>; children: ReactNode }) {
  return (
    <AlertDialogPrimitive.Description ref={ref} className={cx(styles.description, className)} {...rest}>
      {children}
    </AlertDialogPrimitive.Description>
  );
}

function AlertDialogFooter({ ref, split = false, className, children, ...rest }: AlertDialogFooterProps) {
  return (
    <div ref={ref} className={cx(styles.footer, split && styles.footerSplit, className)} {...rest}>
      {children}
    </div>
  );
}

function AlertDialogCancel({
  ref,
  render,
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLButtonElement> & {
  ref?: Ref<HTMLButtonElement>;
  render?: ReactElement;
  children?: ReactNode;
}) {
  const ctx = useContext(AlertDialogContext);
  const assignCancelRef = (node: HTMLButtonElement | null) => {
    if (ctx) ctx.safeCancelRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref && "current" in ref) ref.current = node;
  };
  return (
    <AlertDialogPrimitive.Close
      ref={assignCancelRef}
      render={render}
      className={className}
      {...rest}
    >
      {children}
    </AlertDialogPrimitive.Close>
  );
}

function AlertDialogAction({
  ref,
  render,
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLButtonElement> & {
  ref?: Ref<HTMLButtonElement>;
  render?: ReactElement;
  children?: ReactNode;
}) {
  return (
    <AlertDialogPrimitive.Close ref={ref} render={render} className={className} {...rest}>
      {children}
    </AlertDialogPrimitive.Close>
  );
}

export const AlertDialog = {
  Root: AlertDialogRoot,
  Trigger: AlertDialogTrigger,
  Portal: AlertDialogPortal,
  Backdrop: AlertDialogBackdrop,
  Content: AlertDialogContent,
  Eyebrow: AlertDialogEyebrow,
  Title: AlertDialogTitle,
  Description: AlertDialogDescription,
  Footer: AlertDialogFooter,
  Cancel: AlertDialogCancel,
  Action: AlertDialogAction,
};
