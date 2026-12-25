import type { KeyboardEvent, ReactElement, ReactNode, RefObject } from "react";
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

export interface AlertDialogTriggerProps {
  render?: ReactElement;
  className?: string;
  children?: ReactNode;
}

export interface AlertDialogContentProps {
  finalFocus?: boolean | RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
}

export interface AlertDialogEyebrowProps {
  tone?: "danger" | "warning" | "neutral";
  leading?: ReactNode;
  className?: string;
  children: ReactNode;
}

export interface AlertDialogFooterProps {
  split?: boolean;
  className?: string;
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

function AlertDialogTrigger({ render, className, children }: AlertDialogTriggerProps) {
  return (
    <AlertDialogPrimitive.Trigger render={render} className={className}>
      {children}
    </AlertDialogPrimitive.Trigger>
  );
}

function AlertDialogPortal({ children }: { children: ReactNode }) {
  return <AlertDialogPrimitive.Portal>{children}</AlertDialogPrimitive.Portal>;
}

function AlertDialogBackdrop({ className }: { className?: string }) {
  return <AlertDialogPrimitive.Backdrop className={cx(styles.backdrop, className)} />;
}

function AlertDialogContent({ finalFocus, className, children }: AlertDialogContentProps) {
  const ctx = useContext(AlertDialogContext);

  // Prevent accidental Enter key from firing a destructive red action unless explicitly focused on it.
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter") return;
    const target = event.target as HTMLElement | null;
    if (!target || target.tagName !== "BUTTON") {
      event.preventDefault();
    }
  };

  return (
    <>
      <AlertDialogBackdrop />
      <AlertDialogPrimitive.Viewport className={styles.viewport}>
        <AlertDialogPrimitive.Popup
          initialFocus={ctx?.safeCancelRef}
          finalFocus={finalFocus}
          onKeyDown={handleKeyDown}
          className={cx(styles.popup, styles.alertPopup, className)}
        >
          {children}
        </AlertDialogPrimitive.Popup>
      </AlertDialogPrimitive.Viewport>
    </>
  );
}

function AlertDialogEyebrow({
  tone = "danger",
  leading,
  className,
  children,
}: AlertDialogEyebrowProps) {
  const defaultIcon =
    tone === "danger" ? (
      <Icon name="alert-triangle" size="xs" />
    ) : tone === "warning" ? (
      <Icon name="alert-circle" size="xs" />
    ) : null;

  return (
    <div
      data-tone={tone}
      className={cx(
        styles.eyebrow,
        tone === "danger" && styles.eyebrowDanger,
        tone === "warning" && styles.eyebrowWarning,
        tone === "neutral" && styles.eyebrowNeutral,
        className,
      )}
    >
      {leading ?? defaultIcon}
      <span>{children}</span>
    </div>
  );
}

function AlertDialogTitle({ className, children }: { className?: string; children: ReactNode }) {
  return <AlertDialogPrimitive.Title className={cx(styles.title, className)}>{children}</AlertDialogPrimitive.Title>;
}

function AlertDialogDescription({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <AlertDialogPrimitive.Description className={cx(styles.description, className)}>
      {children}
    </AlertDialogPrimitive.Description>
  );
}

function AlertDialogFooter({ split = false, className, children }: AlertDialogFooterProps) {
  return <div className={cx(styles.footer, split && styles.footerSplit, className)}>{children}</div>;
}

function AlertDialogCancel({
  render,
  className,
  children,
}: {
  render?: ReactElement;
  className?: string;
  children?: ReactNode;
}) {
  const ctx = useContext(AlertDialogContext);
  return (
    <AlertDialogPrimitive.Close
      ref={ctx?.safeCancelRef}
      render={render}
      className={className}
    >
      {children}
    </AlertDialogPrimitive.Close>
  );
}

function AlertDialogAction({
  render,
  className,
  children,
}: {
  render?: ReactElement;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <AlertDialogPrimitive.Close render={render} className={className}>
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
